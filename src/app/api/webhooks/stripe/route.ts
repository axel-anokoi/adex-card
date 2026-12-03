import { headers } from "next/headers";
import { NextResponse } from "next/server";
import Stripe from "stripe";
import { getStripeServer } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPurchaseConfirmationEmail, sendImplicitAccountActivationEmail } from "@/app/api/checkout/route";

interface PurchaseResult {
  purchase_id: string;
  customer_email: string | null;
  customer_name: string;
  total_amount: number;
  codes: Array<{ code: string; product_name: string; unit_price: number }>;
}

export async function POST(request: Request) {
  const stripe = getStripeServer();
  const body = await request.text();
  const signature = (await headers()).get("stripe-signature");
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!signature || !webhookSecret) {
    return NextResponse.json(
      { error: "Signature Stripe ou secret webhook manquant" },
      { status: 400 },
    );
  }

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch (error) {
    console.error("Webhook signature error:", error);
    return NextResponse.json({ error: "Signature invalide" }, { status: 400 });
  }

  // Use service-role client: bypasses RLS on webhook_events and purchase tables
  const supabase = createAdminClient();

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;

        // Idempotency guard — Stripe may retry webhooks
        const { data: existingEvent } = await supabase
          .from("webhook_events")
          .select("id")
          .eq("provider", "stripe")
          .eq("event_id", event.id)
          .single();

        if (existingEvent) {
          return NextResponse.json({ received: true });
        }

        await supabase.from("webhook_events").insert({
          provider:   "stripe",
          event_id:   event.id,
          event_type: "checkout.session.completed",
        });

        const purchaseId = session.metadata?.purchase_id;
        if (!purchaseId) {
          console.error("checkout.session.completed: missing purchase_id in metadata", session.id);
          break;
        }

        if (session.payment_status !== "paid") {
          console.warn("checkout.session.completed without paid status", { sessionId: session.id, purchaseId });
          break;
        }

        // The session must be the one created at checkout for this purchase and
        // its amount must cover the purchase total.
        const { data: purchase } = await supabase
          .from("purchases")
          .select("id, status, total_amount, stripe_session_id")
          .eq("id", purchaseId)
          .maybeSingle();

        if (!purchase) {
          console.error("checkout.session.completed: unknown purchase", { purchaseId, sessionId: session.id });
          break;
        }
        if (purchase.status === "paid") break; // idempotent

        if (
          (purchase.stripe_session_id && purchase.stripe_session_id !== session.id) ||
          session.currency?.toLowerCase() !== "eur" ||
          session.amount_total == null ||
          session.amount_total < Math.round(Number(purchase.total_amount) * 100)
        ) {
          console.error("checkout.session.completed: session does not match purchase", { purchaseId, sessionId: session.id });
          break;
        }

        // Finalize atomically: codes → sold, purchase → paid, reservations deleted
        const { data: finalized, error: finalizeError } = await supabase.rpc(
          "finalize_purchase",
          { p_purchase_id: purchaseId, p_stripe_session_id: session.id },
        );

        if (finalizeError) {
          const { data: refetched } = await supabase
            .from("purchases")
            .select("status")
            .eq("id", purchaseId)
            .maybeSingle();
          if (refetched?.status === "paid" || refetched?.status === "refunded") break; // already finalized / refunded
          console.error("finalize_purchase failed:", finalizeError, { purchaseId });
          // Return 500 so Stripe retries the webhook — and forget the event,
          // otherwise the retry is swallowed by the idempotency guard above.
          await supabase
            .from("webhook_events")
            .delete()
            .eq("provider", "stripe")
            .eq("event_id", event.id);
          return NextResponse.json(
            { error: "Erreur finalisation achat" },
            { status: 500 },
          );
        }

        const result = finalized as PurchaseResult & { status?: string };
        if (result?.status === "pending_manual_review") {
          // Late payment without stock: incident + admin notification in DB (S5-01)
          console.warn("Stripe webhook: late payment, manual review", { purchaseId });
          break;
        }

        let activationLink: string | null = null;
        let customerName = result?.customer_name;
        if (result?.purchase_id) {
          const { data: pd } = await supabase
            .from("purchases")
            .select("activation_link, customer_name")
            .eq("id", result.purchase_id)
            .single();
          activationLink = (pd as { activation_link?: string | null } | null)?.activation_link ?? null;
          customerName = pd?.customer_name || customerName;
        }

        if (result?.customer_email) {
          try {
            await sendPurchaseConfirmationEmail(result.customer_email, result);
          } catch (e) {
            console.error("Stripe webhook confirmation email failed:", e);
          }
          if (activationLink) {
            try {
              await sendImplicitAccountActivationEmail(result.customer_email, customerName, activationLink);
              await supabase.from("purchases").update({ activation_link: null }).eq("id", result.purchase_id);
            } catch (e) {
              console.error("Stripe webhook activation email failed:", e);
            }
          }
        }

        break;
      }

      case "checkout.session.expired": {
        const session = event.data.object as Stripe.Checkout.Session;
        const purchaseId = session.metadata?.purchase_id;

        if (!purchaseId) break;

        // The cart_reservation expiry (32 min) and purge_expired_reservations()
        // handle cleanup automatically. Optionally mark purchase as failed here.
        await supabase
          .from("purchases")
          .update({ status: "failed" })
          .eq("id", purchaseId)
          .eq("status", "pending");

        break;
      }

      default:
        break;
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Webhook processing error:", error);
    return NextResponse.json({ error: "Erreur traitement webhook" }, { status: 500 });
  }
}
