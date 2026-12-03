import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  PURCHASE_ACCESS_COOKIE,
  UUID_RE,
  canAccessPurchase,
} from "@/lib/purchase-access";

const NO_STORE = { "Cache-Control": "no-store, private" };

function notFound() {
  // Same answer for "unknown id" and "no proof of access": no existence oracle.
  return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
}

// Polling endpoint for the success page. Knowing the purchase UUID is NOT
// enough: the caller must be the logged-in owner, or present the guest
// access cookie set by /api/checkout in the buying browser (S3).
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  if (!id || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400, headers: NO_STORE });
  }

  const supabase = createAdminClient();

  const { data: purchase, error } = await supabase
    .from("purchases")
    .select(`
      id,
      status,
      total_amount,
      user_id,
      access_token_hash,
      created_at,
      purchase_items (
        gift_code:gift_code_id ( code ),
        product:product_id (
          amount,
          category:category_id ( name )
        ),
        unit_price
      )
    `)
    .eq("id", id)
    .maybeSingle();

  if (error) {
    // Never log the row: it contains gift codes.
    console.error("purchases/[id]: lookup failed", { code: error.code });
    return NextResponse.json({ error: "Internal error" }, { status: 500, headers: NO_STORE });
  }
  // Resolve the session even when the purchase does not exist, so that
  // "unknown id" and "no proof of access" take the same time (no timing
  // oracle on the existence of a purchase UUID).
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  const cookieToken = req.cookies.get(PURCHASE_ACCESS_COOKIE)?.value ?? null;

  if (!purchase || !canAccessPurchase(purchase, user?.id, cookieToken)) {
    return notFound();
  }

  // Only return codes once the purchase is confirmed paid
  if (purchase.status !== "paid") {
    return NextResponse.json({ status: purchase.status }, { headers: NO_STORE });
  }

  // Supabase returns arrays for nested selects; normalize to single object
  const codes = (purchase.purchase_items ?? []).map((item: Record<string, unknown>) => {
    const gc      = Array.isArray(item.gift_code)  ? item.gift_code[0]  : item.gift_code  as { code?: string } | null;
    const product = Array.isArray(item.product)    ? item.product[0]    : item.product    as { amount?: number; category?: { name?: string } | { name?: string }[] | null } | null;
    const cat     = product?.category
      ? (Array.isArray(product.category) ? product.category[0] : product.category) as { name?: string } | null
      : null;
    return {
      code:         gc?.code ?? "",
      product_name: cat?.name ? `${cat.name} ${product?.amount ?? ""} FCFA` : "Produit",
      unit_price:   (item.unit_price as number) ?? 0,
    };
  });

  return NextResponse.json(
    {
      status:       purchase.status,
      total_amount: purchase.total_amount,
      codes,
    },
    { headers: NO_STORE },
  );
}
