import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { sendMail } from "@/lib/mail";
import {
  PURCHASE_ACCESS_COOKIE,
  UUID_RE,
  canAccessPurchase,
  escapeHtml,
} from "@/lib/purchase-access";
import { RATE_LIMITS, getClientIp, hitRateLimit } from "@/lib/rate-limit";

/** Minimum delay between two resends for the same purchase. */
const RESEND_COOLDOWN_MS = 5 * 60 * 1000;

// Resends the codes of a PAID purchase, only to the email on record.
// Same proof of access as GET /api/purchases/[id] (owner session or guest
// cookie), plus a per-purchase cooldown, so the route cannot be used to
// spam an address or to relay mail for purchases the caller does not own.
// Paid purchases can only be created by the server (S4).
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  if (!id || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  }

  // S5-02: per-IP limit on top of the per-purchase cooldown below
  const rl = await hitRateLimit("resend:ip", getClientIp(req.headers), RATE_LIMITS.resendEmailPerIp);
  if (rl !== "allowed") {
    return NextResponse.json(
      { error: rl === "limited" ? "Trop de demandes. Réessayez plus tard." : "Service momentanément indisponible." },
      { status: rl === "limited" ? 429 : 503 },
    );
  }

  const supabase = createAdminClient();

  const { data: purchase, error } = await supabase
    .from("purchases")
    .select(`
      id, status, customer_email, user_id, access_token_hash, created_at,
      user:user_id(email),
      purchase_items(
        unit_price,
        gift_code:gift_code_id(code),
        product:product_id(
          amount,
          category:category_id(name)
        )
      )
    `)
    .eq("id", id)
    .maybeSingle();

  if (error) {
    console.error("resend-email: lookup failed", { code: error.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500 });
  }

  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  const cookieToken = req.cookies.get(PURCHASE_ACCESS_COOKIE)?.value ?? null;

  if (!purchase || !canAccessPurchase(purchase, user?.id, cookieToken)) {
    return NextResponse.json({ error: "Commande introuvable" }, { status: 404 });
  }

  if (purchase.status !== "paid") {
    return NextResponse.json({ error: "Commande non payée" }, { status: 400 });
  }

  const rawUser = purchase.user;
  const userEmail = ((Array.isArray(rawUser) ? rawUser[0] : rawUser) as { email?: string } | null)?.email ?? null;
  const email = purchase.customer_email || userEmail;

  if (!email) {
    return NextResponse.json({ error: "Aucun email disponible pour cette commande" }, { status: 400 });
  }

  type RawItem = {
    unit_price: number;
    gift_code: { code: string }[] | { code: string } | null;
    product: { amount?: number; category: { name: string }[] | { name: string } | null }[] | { amount?: number; category: { name: string } | null } | null;
  };

  const items = purchase.purchase_items as unknown as RawItem[];
  const codes = items.flatMap((item) => {
    const gc = Array.isArray(item.gift_code) ? item.gift_code[0] : item.gift_code;
    const code = gc?.code;
    const prod = Array.isArray(item.product) ? item.product[0] : item.product;
    const cat = Array.isArray(prod?.category) ? prod.category[0] : prod?.category;
    const product_name = cat?.name ? `${cat.name} ${prod?.amount ?? ""} FCFA` : "Produit";
    return code ? [{ code, product_name }] : [];
  });

  if (codes.length === 0) {
    return NextResponse.json({ error: "Aucun code trouvé pour cette commande" }, { status: 400 });
  }

  // Atomic cooldown: only one request per window wins the update.
  const cutoff = new Date(Date.now() - RESEND_COOLDOWN_MS).toISOString();
  const { data: claimed, error: claimError } = await supabase
    .from("purchases")
    .update({ codes_email_last_sent_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "paid")
    // value quoted: an ISO timestamp contains reserved characters ('.', ':')
    .or(`codes_email_last_sent_at.is.null,codes_email_last_sent_at.lt."${cutoff}"`)
    .select("id");

  if (claimError) {
    console.error("resend-email: cooldown update failed", { code: claimError.code });
    return NextResponse.json({ error: "Erreur interne" }, { status: 500 });
  }
  if (!claimed || claimed.length === 0) {
    return NextResponse.json(
      { error: "Un email vient déjà d'être envoyé. Réessayez dans quelques minutes." },
      { status: 429 },
    );
  }

  const byProduct = codes.reduce<Record<string, string[]>>(
    (acc, { product_name, code }) => {
      (acc[product_name] ??= []).push(code);
      return acc;
    },
    {},
  );

  const codesHtml = Object.entries(byProduct)
    .map(
      ([name, cs]) => `
        <div style="margin-bottom:20px;padding:12px;border:1px solid #333;border-radius:8px;">
          <strong style="color:#00ffe0;">${escapeHtml(name)}</strong><br/>
          ${cs.map((c) => `<code style="display:block;background:#1a1a1a;color:#fff;padding:6px 8px;margin-top:6px;font-family:monospace;border-radius:4px;">${escapeHtml(c)}</code>`).join("")}
        </div>`,
    )
    .join("");

  const textCodes = Object.entries(byProduct)
    .map(([name, cs]) => `${name}:\n${cs.join("\n")}`)
    .join("\n\n");

  try {
    await sendMail({
      to: email,
      subject: "Vos codes cadeaux — Adex Card",
      text: `Voici vos codes suite à votre commande :\n\n${textCodes}\n\nCeci est un email automatique.`,
      html: `
        <div style="font-family:sans-serif;color:#eee;background:#0d0d0d;max-width:600px;margin:0 auto;padding:24px;border-radius:12px;">
          <h2 style="color:#00ffe0;margin-top:0;">Vos codes cadeaux — Adex Card</h2>
          <p>Voici vos codes suite à votre commande :</p>
          ${codesHtml}
          <p style="margin-top:30px;font-size:12px;color:#666;">Ceci est un email automatique, merci de ne pas y répondre.</p>
        </div>`,
    });
  } catch {
    // sendMail already logs the transport error (without the body)
    return NextResponse.json({ error: "Erreur lors de l'envoi de l'email" }, { status: 502 });
  }

  return NextResponse.json({ success: true });
}
