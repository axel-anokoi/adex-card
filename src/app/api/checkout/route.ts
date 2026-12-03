import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendMail } from "@/lib/mail";
import crypto from "crypto";
import { GENIUSPAY_BASE_URL } from "@/lib/payments/geniuspay";
import { RATE_LIMITS, getClientIp, hitRateLimit, hitRateLimits } from "@/lib/rate-limit";
import {
  createPurchaseAccessToken,
  escapeHtml,
  setPurchaseAccessCookie,
} from "@/lib/purchase-access";

const checkoutSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        eur: z.number().positive(),
        // Sanity bound only: the real per-order / per-account limits are
        // enforced (and configurable) in checkout_reserve_codes (S5).
        quantity: z.number().int().positive().max(100),
        cat: z.string().optional(),
      }),
    )
    .min(1)
    .max(100),
  paymentMethod: z.string().optional().default("geniuspay"),
  customer: z.object({
    fullName: z.string().min(1),
    phone: z.string().min(1),
    // Normalized: the same mailbox must map to one account and one rate-limit bucket
    email: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.string().email().max(254))
      .optional()
      .or(z.literal("")),
  }),
  createAccountConsent: z.boolean().optional(),
  promo: z
    .object({ code: z.string(), discount: z.number() })
    .nullable()
    .optional(),
});

// GeniusPay methods. Valid API methods: wave, pawapay, paystack, orange_money, mtn_money, card
const GENIUSPAY_METHOD_MAP: Record<string, string | null> = {
  geniuspay:    null,          // auto: GeniusPay hosted checkout, user picks
  wave:         "wave",
  moov:         "pawapay",     // Moov Money via PawaPay aggregator
  orange_money: "orange_money",
  mtn_money:    "mtn_money",
  djamo:        null,
};

// Only methods backed by a payment provider that confirms the payment
// server-side (Stripe webhook, GeniusPay webhook/API). No "finalize now" path.
function isSupportedPaymentMethod(method: string): boolean {
  if (method === "card") return Boolean(process.env.STRIPE_SECRET_KEY);
  return Object.prototype.hasOwnProperty.call(GENIUSPAY_METHOD_MAP, method);
}

interface PurchaseResult {
  purchase_id: string;
  customer_email: string | null;
  customer_name: string;
  total_amount: number;
  codes: Array<{ code: string; product_name: string; unit_price: number }>;
}

export async function POST(request: Request) {
  try {
    const payload = await request.json();
    const parsed = checkoutSchema.safeParse(payload);

    

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Données de commande invalides", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const { items, paymentMethod, customer, promo, createAccountConsent } = parsed.data;

    if (!isSupportedPaymentMethod(paymentMethod)) {
      return NextResponse.json(
        { error: "Moyen de paiement non disponible" },
        { status: 400 },
      );
    }

    // Session client: identifies the caller only. Every DB write and payment RPC
    // goes through the service-role client (the RPCs are restricted to service_role).
    const supabase = await createClient();
    const checkoutClient = createAdminClient();
    let implicitAccountCreated = false;
    let activationLink: string | null = null;

    

    // Authentication required — sold_to_user_id NOT NULL constraint on gift_codes
    const { data: { user } } = await supabase.auth.getUser();
    let checkoutUserId = user?.id;

    // S5-02: per-account limits (checkout_reserve_codes) are bypassable with
    // new guest accounts, so also limit per client IP and per email.
    const clientIp = getClientIp(request.headers);
    const limited = await hitRateLimits([
      { scope: "checkout:ip",    identifier: clientIp,                                rule: RATE_LIMITS.checkoutPerIp },
      // Logged-in: per account (customer.email is client-supplied and could
      // be varied to dodge the limit, or set to a victim's address to lock it)
      user
        ? { scope: "checkout:user",  identifier: user.id,                        rule: RATE_LIMITS.checkoutPerEmail }
        : { scope: "checkout:email", identifier: customer.email || null,         rule: RATE_LIMITS.checkoutPerEmail },
    ]);
    if (limited !== "allowed") {
      return NextResponse.json(
        { error: limited === "limited"
            ? "Trop de tentatives de commande. Réessayez dans quelques minutes."
            : "Service momentanément indisponible, réessayez." },
        { status: limited === "limited" ? 429 : 503 },
      );
    }

    if (!checkoutUserId) {
      
      if (!customer.email) {
        return NextResponse.json(
          { error: "Une adresse email est requise pour créer votre compte et envoyer vos codes." },
          { status: 400 },
        );
      }

      if (!createAccountConsent) {
        return NextResponse.json(
          { error: "Veuillez confirmer la création du compte avant de payer." },
          { status: 400 },
        );
      }


      // Look the account up in auth.users (source of truth, case-insensitive),
      // not in public.users.email (client-editable before 20261203100400, R-01).
      const { data: existingUserId, error: existingProfileError } = await checkoutClient.rpc(
        "find_auth_user_id_by_email",
        { p_email: customer.email },
      );

      if (existingProfileError) {
        console.error("Implicit account lookup error:", { code: existingProfileError.code });
        return NextResponse.json(
          { error: "Erreur lors de la vérification du compte client" },
          { status: 500 },
        );
      }

      if (existingUserId) {
        checkoutUserId = existingUserId as string;
      } else {
        // Account creation is the cheapest way around per-account limits
        const accountLimit = await hitRateLimit("guest_account:ip", clientIp, RATE_LIMITS.guestAccountPerIp);
        if (accountLimit !== "allowed") {
          return NextResponse.json(
            { error: accountLimit === "limited"
                ? "Trop de comptes créés depuis cette connexion. Réessayez plus tard ou connectez-vous."
                : "Service momentanément indisponible, réessayez." },
            { status: accountLimit === "limited" ? 429 : 503 },
          );
        }

        const nameParts = customer.fullName.trim().split(/\s+/);
        const nom = nameParts.slice(-1).join(" ");
        const prenoms = nameParts.slice(0, -1).join(" ") || customer.fullName.trim();
        const temporaryPassword = crypto.randomBytes(18).toString("base64url");

        const { data: createdUser, error: createUserError } =
          await checkoutClient.auth.admin.createUser({
            email: customer.email,
            password: temporaryPassword,
            email_confirm: true,
            user_metadata: {
              nom,
              prenoms,
              telephone: customer.phone,
              implicit_checkout: true,
            },
          });

        if (createUserError || !createdUser.user) {
          console.error("Implicit account creation error:", createUserError);
          return NextResponse.json(
            { error: "Impossible de créer le compte client automatiquement" },
            { status: 500 },
          );
        }

        checkoutUserId = createdUser.user.id;
        implicitAccountCreated = true;

        const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
        const { data: activationData, error: activationLinkError } =
          await checkoutClient.auth.admin.generateLink({
            type: "recovery",
            email: customer.email,
            options: { redirectTo: `${origin}/auth/callback?next=/activate` },
          });

        if (activationLinkError) {
          console.error("Implicit account activation link error:", activationLinkError);
        } else {
          activationLink = activationData.properties?.action_link ?? null;
        }
      }
    }

    // 0. Release expired reservations first, so that stock blocked by
    //    abandoned checkouts is available again even without pg_cron (S5).
    const { error: purgeError } = await checkoutClient.rpc("purge_expired_reservations");
    if (purgeError) {
      console.error("purge_expired_reservations error:", { code: purgeError.code });
    }

    // 1. Validate stock and fetch pricing from DB
    const productIds = items.map((item) => item.id);
    const { data: products, error: prodError } = await checkoutClient
      .from("products")
      .select("id, stock_available, buy_price, sell_price, category_id")
      .in("id", productIds);

    if (prodError || !products) {
      return NextResponse.json(
        { error: "Erreur lors de la récupération des produits" },
        { status: 500 },
      );
    }

    const productMap = new Map(products.map((p) => [p.id, p]));

    for (const item of items) {
      const product = productMap.get(item.id);
      if (!product || item.quantity > product.stock_available) {
        return NextResponse.json(
          { error: `Stock insuffisant pour ${item.name}` },
          { status: 400 },
        );
      }
      // Server-side price validation — prevents client-side price manipulation
      if (Math.abs(item.eur - product.sell_price) > 0.5) {
        return NextResponse.json(
          { error: `Le prix de "${item.name}" a changé. Veuillez actualiser la page et réessayer.` },
          { status: 409 },
        );
      }
    }

    // 2. Calculate amounts using DB prices (not client-supplied)
    let totalSale = 0;
    let totalCost = 0;
    for (const item of items) {
      const product = productMap.get(item.id)!;
      totalSale += product.sell_price * item.quantity;
      totalCost += product.buy_price * item.quantity;
    }
    // Promo: never trust the client-supplied discount — recompute it server-side.
    let discountAmount = 0;
    let discountCodeId: string | null = null;
    if (promo?.code) {
      const { data: discountRows, error: discountError } = await checkoutClient.rpc(
        "validate_discount_code",
        {
          p_code:         promo.code,
          p_user_id:      checkoutUserId,
          p_order_amount: totalSale,
          p_product_id:   null,
          p_category_id:  null,
        },
      );
      const discount = (discountRows as Array<{
        discount_code_id: string | null;
        computed_discount: number | null;
        is_valid: boolean;
        rejection_reason: string | null;
      }> | null)?.[0];

      if (discountError || !discount?.is_valid) {
        if (discountError) console.error("validate_discount_code error:", discountError);
        return NextResponse.json(
          { error: discount?.rejection_reason ?? "Code promo invalide" },
          { status: 400 },
        );
      }
      discountAmount = Math.min(Math.max(Number(discount.computed_discount ?? 0), 0), totalSale);
      discountCodeId = discount.discount_code_id;
    }

    const finalAmount = totalSale - discountAmount;
    const totalProfit = finalAmount - totalCost;

    // 3. Atomic reservation — SELECT FOR UPDATE SKIP LOCKED inside the RPC.
    //    Creates the purchase (pending) + cart_reservations + purchase_items
    //    in one transaction. Any exception rolls everything back.
    const { data: reservation, error: rpcError } = await checkoutClient.rpc(
      "checkout_reserve_codes",
      {
        p_items: items.map((item) => ({
          product_id:  item.id,
          name:        item.name,
          quantity:    item.quantity,
          unit_price:  productMap.get(item.id)!.sell_price,
          unit_cost:   productMap.get(item.id)!.buy_price,
          category_id: productMap.get(item.id)!.category_id,
        })),
        p_customer: {
          full_name: customer.fullName,
          phone:     customer.phone,
          email:     customer.email ?? "",
        },
        p_payment_method: paymentMethod,
        p_total_amount:   finalAmount,
        p_total_cost:     totalCost,
        p_total_profit:   totalProfit,
        p_user_id:        checkoutUserId,
      },
    );

    if (rpcError || !reservation) {
      const msg  = rpcError?.message ?? "";
      const code = (rpcError as { code?: string } | null)?.code ?? "";

      if (msg.includes("gift_code_not_available") || code === "23505") {
        return NextResponse.json(
          { error: "Plus de codes disponibles pour un ou plusieurs articles" },
          { status: 400 },
        );
      }
      if (msg.includes("too_many_reservations")) {
        return NextResponse.json(
          { error: "Trop de commandes en attente, veuillez patienter quelques minutes" },
          { status: 429 },
        );
      }
      if (msg.includes("reservation_quota_exceeded")) {
        return NextResponse.json(
          { error: "Vous avez déjà trop de codes réservés en attente de paiement. Finalisez ou attendez l'expiration de vos commandes en cours." },
          { status: 429 },
        );
      }
      if (msg.includes("quantity_limit_exceeded") || msg.includes("invalid_items")) {
        return NextResponse.json(
          { error: "Quantité trop élevée pour une seule commande. Réduisez le nombre de codes et réessayez." },
          { status: 400 },
        );
      }
      console.error("checkout_reserve_codes error:", rpcError);
      return NextResponse.json(
        { error: "Erreur lors de la réservation" },
        { status: 500 },
      );
    }

    const rpcResult       = reservation as { purchase_id: string; expires_at: string; reservation_duration_min: number };
    const purchaseId      = rpcResult.purchase_id;
    const expiresAt       = rpcResult.expires_at;
    const reservationMins = rpcResult.reservation_duration_min ?? 32;

    // Guest proof of access to /api/purchases/[id] (S3): random token in an
    // httpOnly cookie for this browser, only its SHA-256 stored in the DB.
    const access = createPurchaseAccessToken();
    const purchaseUpdate: Record<string, unknown> = { access_token_hash: access.hash };
    // Activation link: webhook handlers send the email after payment confirmation
    if (implicitAccountCreated && activationLink) {
      purchaseUpdate.activation_link = activationLink;
    }
    if (discountCodeId) {
      purchaseUpdate.discount_code_id = discountCodeId;
      purchaseUpdate.discount_amount = discountAmount;
    }
    const { error: purchaseUpdateError } = await checkoutClient
      .from("purchases")
      .update(purchaseUpdate)
      .eq("id", purchaseId);
    if (purchaseUpdateError) {
      // Without the update the discount would be lost and the success page
      // could not show the codes: release the reservation instead.
      console.error("Checkout purchase update error:", { code: purchaseUpdateError.code });
      await checkoutClient.rpc("cancel_purchase", { p_purchase_id: purchaseId });
      return NextResponse.json(
        { error: "Erreur lors de la création de la commande" },
        { status: 500 },
      );
    }

    // 4a. Stripe card payment — webhook will finalize once paid
    if (paymentMethod === "card" && process.env.STRIPE_SECRET_KEY) {
      const { getStripeServer } = await import("@/lib/stripe/server");
      const stripe = getStripeServer();
      const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

      const session = await stripe.checkout.sessions.create({
        payment_method_types: ["card"],
        mode: "payment",
        line_items: items.map((item) => ({
          price_data: {
            currency:     "eur",
            product_data: { name: item.name },
            unit_amount:  Math.round(productMap.get(item.id)!.sell_price * 100),
          },
          quantity: item.quantity,
        })),
        metadata:    { purchase_id: purchaseId },
        success_url: `${origin}/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url:  `${origin}/cart`,
      });

      await checkoutClient
        .from("purchases")
        .update({ stripe_session_id: session.id })
        .eq("id", purchaseId);

      const stripeResponse = NextResponse.json({ data: { url: session.url, id: session.id, purchase_id: purchaseId, expires_at: expiresAt, reservation_duration_min: reservationMins } });
      setPurchaseAccessCookie(stripeResponse, purchaseId, access.token);
      return stripeResponse;
    }

    // 4b. GeniusPay — auto or specific method
    if (Object.prototype.hasOwnProperty.call(GENIUSPAY_METHOD_MAP, paymentMethod)) {
      const publicKey  = process.env.GENIUSPAY_PUBLIC_KEY;
      const secretKey  = process.env.GENIUSPAY_SECRET_KEY;

      if (!publicKey || !secretKey) {
        await checkoutClient.rpc("cancel_purchase", { p_purchase_id: purchaseId });
        return NextResponse.json(
          { error: "Paiement mobile indisponible pour le moment" },
          { status: 503 },
        );
      }

      if (Math.round(finalAmount) < 200) {
        await checkoutClient.rpc("cancel_purchase", { p_purchase_id: purchaseId });
        return NextResponse.json(
          { error: "Le montant minimum de commande est de 200 FCFA" },
          { status: 400 },
        );
      }

      const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
      const gpPayload: Record<string, unknown> = {
        amount:      Math.round(finalAmount),
        currency:    "XOF",
        description: "Commande Adex Card",
        success_url: `${origin}/success?pid=${purchaseId}`,
        error_url:   `${origin}/payment-failed?pid=${purchaseId}`,
        metadata:    { purchase_id: purchaseId },
        customer: {
          name:  customer.fullName,
          phone: customer.phone,
          ...(customer.email ? { email: customer.email } : {}),
        },
      };

      const gpMethod = GENIUSPAY_METHOD_MAP[paymentMethod];
      if (gpMethod) gpPayload.payment_method = gpMethod;

      const gpRes  = await fetch(`${GENIUSPAY_BASE_URL}/payments`, {
        method:  "POST",
        headers: {
          "X-API-Key":    publicKey,
          "X-API-Secret": secretKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(gpPayload),
      });

      console.log("GeniusPay response status:", gpRes.status);

      const gpContentType = gpRes.headers.get("content-type") ?? "";
      if (!gpContentType.includes("application/json")) {
        const raw = await gpRes.text();
        console.error("GeniusPay non-JSON response:", gpRes.status, raw.slice(0, 200));
        await checkoutClient.rpc("cancel_purchase", { p_purchase_id: purchaseId });
        return NextResponse.json(
          { error: "Service de paiement indisponible, veuillez réessayer" },
          { status: 502 },
        );
      }
      const gpData = await gpRes.json() as { success: boolean; error?: { message?: string }; data?: { reference?: string; checkout_url?: string; payment_url?: string } };

      if (!gpData.success) {
        console.error("GeniusPay error:", gpData);
        await checkoutClient.rpc("cancel_purchase", { p_purchase_id: purchaseId });
        return NextResponse.json(
          { error: gpData.error?.message || "Erreur lors de la création du paiement" },
          { status: 400 },
        );
      }

      const gpTx = gpData.data ?? {};

      await checkoutClient
        .from("purchases")
        .update({ geniuspay_reference: gpTx.reference })
        .eq("id", purchaseId);

      const gpResponse = NextResponse.json({ data: { url: gpTx.checkout_url || gpTx.payment_url, purchase_id: purchaseId, expires_at: expiresAt, reservation_duration_min: reservationMins } });
      setPurchaseAccessCookie(gpResponse, purchaseId, access.token);
      return gpResponse;
    }

    // Unreachable: payment method validated above. Never finalize without a
    // provider-confirmed payment — release the reservation instead.
    await checkoutClient.rpc("cancel_purchase", { p_purchase_id: purchaseId });
    return NextResponse.json(
      { error: "Moyen de paiement non disponible" },
      { status: 400 },
    );
  } catch (error) {
    console.error("Checkout error:", error);
    return NextResponse.json(
      { error: "Erreur interne lors du checkout" },
      { status: 500 },
    );
  }
}

export async function sendImplicitAccountActivationEmail(
  email: string,
  customerName: string,
  activationLink: string | null,
) {
  const activationText = activationLink
    ? `Cliquez sur ce lien pour définir votre mot de passe : ${activationLink}`
    : "Utilisez la page de mot de passe oublié avec cette adresse email afin de définir votre mot de passe.";
  const activationHtml = activationLink
    ? `<p><a href="${escapeHtml(activationLink)}" style="display:inline-block;background:linear-gradient(135deg,#00ffe0,#7b2fff);color:#000;padding:12px 18px;text-decoration:none;border-radius:8px;font-weight:800;">Activer mon compte</a></p>`
    : "<p>Utilisez la page <strong>Mot de passe oublié</strong> avec cette adresse email afin de définir votre mot de passe.</p>";

  await sendMail({
    to: email,
    subject: "Activez votre compte Adex Card",
    text: `Bonjour ${customerName},\n\nUn compte Adex Card a été créé avec votre accord pendant votre achat. ${activationText}\n\nVous pourrez ensuite retrouver l'historique de vos commandes depuis votre tableau de bord.`,
    html: `
      <div style="font-family:sans-serif;color:#eee;background:#0d0d0d;max-width:600px;margin:0 auto;padding:24px;border-radius:12px;">
        <h2 style="color:#00ffe0;margin-top:0;">Votre compte Adex Card est prêt</h2>
        <p>Bonjour ${escapeHtml(customerName)},</p>
        <p>Un compte a été créé avec votre accord pendant votre achat.</p>
        ${activationHtml}
        <p>Vous pourrez ensuite retrouver votre historique de commandes depuis votre tableau de bord.</p>
        <p style="margin-top:30px;font-size:12px;color:#666;">Vous pouvez supprimer votre compte depuis votre profil ou contacter le support.</p>
      </div>`,
  });
}

export async function sendPurchaseConfirmationEmail(
  email: string,
  result: PurchaseResult,
) {
  // Group codes by product name for a cleaner email layout
  const byProduct = result.codes.reduce<Record<string, string[]>>(
    (acc, { product_name, code }) => {
      (acc[product_name] ??= []).push(code);
      return acc;
    },
    {},
  );

  const codesHtml = Object.entries(byProduct)
    .map(
      ([name, codes]) => `
        <div style="margin-bottom:20px;padding:12px;border:1px solid #333;border-radius:8px;">
          <strong style="color:#00ffe0;">${escapeHtml(name)}</strong><br/>
          ${codes
            .map(
              (c) =>
                `<code style="display:block;background:#1a1a1a;color:#fff;padding:6px 8px;margin-top:6px;font-family:monospace;border-radius:4px;">${escapeHtml(c)}</code>`,
            )
            .join("")}
        </div>`,
    )
    .join("");

  const textCodes = Object.entries(byProduct)
    .map(([name, codes]) => `${name}:\n${codes.join("\n")}`)
    .join("\n\n");

  await sendMail({
    to: email,
    subject: "Confirmation de commande — Adex Card",
    text: `Merci pour votre achat !\n\nVoici vos codes :\n\n${textCodes}\n\nCeci est un email automatique.`,
    html: `
      <div style="font-family:sans-serif;color:#eee;background:#0d0d0d;max-width:600px;margin:0 auto;padding:24px;border-radius:12px;">
        <h2 style="color:#00ffe0;margin-top:0;">Merci pour votre commande !</h2>
        <p>Votre paiement a été validé. Voici vos codes cadeaux :</p>
        ${codesHtml}
        <p style="margin-top:30px;font-size:12px;color:#666;">Ceci est un email automatique, merci de ne pas y répondre.</p>
      </div>`,
  });
}
