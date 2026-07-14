import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function GET(_: Request, context: RouteContext) {
  try {
    const { slug } = await context.params;

    const supabase = await createClient();

    const { data, error } = await supabase
      .from("products")
      .select(`
        id,
        category:category_id(id, slug, name, usage_guide_steps, region_notice_title, region_notice_body, region_notice_steps),
        amount,
        sell_price,
        buy_price,
        stock_available,
        is_active,
        created_at
      `)
      .eq("slug", slug)
      .eq("is_active", true)
      .single();

    if (error || !data) {
      return NextResponse.json({ error: "Produit introuvable" }, { status: 404 });
    }

    return NextResponse.json({ data });
  } catch (error) {
    console.error("Product detail error:", error);
    return NextResponse.json({ error: "Erreur lors du chargement du produit" }, { status: 500 });
  }
}
