import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { chunkForInFilter, isMissingColumnError, UUID_RE } from "@/lib/gift-codes";

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function checkAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { isAdmin: false, user: null, supabase };
  }

  const { data: userData } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .single();

  return { isAdmin: userData?.role === "admin", user, supabase };
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

interface CodeRow {
  id: string;
  code: string;
  status: string;
  buy_price: number;
  sold_to_user_id: string | null;
  sold_at: string | null;
  batch_reference: string | null;
  expires_at: string | null;
  created_at: string;
  created_by?: string | null;
}

interface UserRow {
  id: string;
  email: string;
  nom: string | null;
  prenoms: string | null;
}

interface PurchaseItemRow {
  gift_code_id: string;
  purchase: {
    customer_name: string | null;
    customer_email: string | null;
    status: string;
    created_at: string;
  } | null;
}

const BASE_COLUMNS =
  "id, code, status, buy_price, sold_to_user_id, sold_at, batch_reference, expires_at, created_at";

// Purchases that actually delivered the code take precedence over
// abandoned / failed attempts that still reference it.
const PURCHASE_STATUS_PRIORITY: Record<string, number> = {
  paid: 0,
  refunded: 1,
  pending_manual_review: 2,
  pending: 3,
  failed: 4,
};

function isSold(row: CodeRow): boolean {
  return (
    row.status === "sold" ||
    row.status === "refunded" ||
    row.sold_at !== null ||
    row.sold_to_user_id !== null
  );
}

function fullName(user: UserRow | undefined): string | null {
  if (!user) return null;
  const name = [user.prenoms, user.nom].filter((p) => p && p.trim() !== "").join(" ").trim();
  return name === "" ? null : name;
}

async function fetchUsers(supabase: Supabase, ids: string[]): Promise<Map<string, UserRow>> {
  const users = new Map<string, UserRow>();
  for (const part of chunkForInFilter(ids, (v) => v)) {
    const { data, error } = await supabase.from("users").select("id, email, nom, prenoms").in("id", part);
    if (error) throw error;
    for (const u of (data ?? []) as UserRow[]) users.set(u.id, u);
  }
  return users;
}

async function fetchBestPurchases(
  supabase: Supabase,
  codeIds: string[]
): Promise<Map<string, NonNullable<PurchaseItemRow["purchase"]>>> {
  const best = new Map<string, NonNullable<PurchaseItemRow["purchase"]>>();
  for (const part of chunkForInFilter(codeIds, (v) => v)) {
    const { data, error } = await supabase
      .from("purchase_items")
      .select("gift_code_id, purchase:purchases(customer_name, customer_email, status, created_at)")
      .in("gift_code_id", part);
    if (error) throw error;

    for (const item of (data ?? []) as unknown as PurchaseItemRow[]) {
      const p = item.purchase;
      if (!p) continue;
      const current = best.get(item.gift_code_id);
      const rank = PURCHASE_STATUS_PRIORITY[p.status] ?? 9;
      const currentRank = current ? (PURCHASE_STATUS_PRIORITY[current.status] ?? 9) : Infinity;
      if (!current || rank < currentRank || (rank === currentRank && p.created_at > current.created_at)) {
        best.set(item.gift_code_id, p);
      }
    }
  }
  return best;
}

// GET: List codes for a product, with traceability
// Each item: base columns + created_by: { id, email } | null
//            + buyer: { name, email } | null (null when not sold)
// If migration 20261030000000 is not applied yet, created_by is null for all.
export async function GET(_: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { isAdmin, supabase } = await checkAdmin();

    if (!isAdmin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "Invalid product id" }, { status: 400 });
    }

    const listCodes = (columns: string) =>
      supabase
        .from("gift_codes")
        .select(columns)
        .eq("product_id", id)
        .order("created_at", { ascending: false });

    let createdBySupported = true;
    let result = await listCodes(`${BASE_COLUMNS}, created_by`);

    if (result.error && isMissingColumnError(result.error)) {
      createdBySupported = false;
      console.warn("[admin/products/codes] created_by column missing, migration not applied");
      result = await listCodes(BASE_COLUMNS);
    }

    if (result.error) {
      console.error("Codes list error:", { pgCode: result.error.code });
      return NextResponse.json({ error: "Failed to fetch codes" }, { status: 500 });
    }

    const rows = (result.data ?? []) as unknown as CodeRow[];

    const soldRows = rows.filter(isSold);
    const creatorIds = createdBySupported
      ? rows.map((r) => r.created_by).filter((v): v is string => !!v)
      : [];
    const buyerIds = soldRows.map((r) => r.sold_to_user_id).filter((v): v is string => !!v);

    const [users, purchases] = await Promise.all([
      fetchUsers(supabase, [...new Set([...creatorIds, ...buyerIds])]),
      fetchBestPurchases(
        supabase,
        soldRows.map((r) => r.id)
      ),
    ]);

    const enriched = rows.map((row) => {
      const { created_by: createdById, ...rest } = row;
      const creator = createdById ? users.get(createdById) : undefined;

      let buyer: { name: string | null; email: string | null } | null = null;
      if (isSold(row)) {
        const purchase = purchases.get(row.id);
        const buyerUser = row.sold_to_user_id ? users.get(row.sold_to_user_id) : undefined;
        const name = purchase?.customer_name?.trim() || fullName(buyerUser);
        const email = purchase?.customer_email?.trim() || buyerUser?.email || null;
        buyer = name || email ? { name: name || null, email } : null;
      }

      return {
        ...rest,
        // null when unknown or when the admin profile cannot be found.
        created_by: createdById && creator ? { id: createdById, email: creator.email } : null,
        buyer,
      };
    });

    return NextResponse.json({ data: enriched });
  } catch (error) {
    console.error("Codes list error:", {
      message: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: "Failed to fetch codes" }, { status: 500 });
  }
}
