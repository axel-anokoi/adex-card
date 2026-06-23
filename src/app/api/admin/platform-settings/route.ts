import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";

const settingsSchema = z.object({
  location: z.string().min(1, "La localisation est requise"),
  contact_email: z.string().email("Email invalide"),
  contact_phone: z.string().min(1, "Le numéro de téléphone est requis"),
  context: z.string().min(1, "Le contexte est requis"),
  description: z.string().min(1, "La description est requise"),
});

async function checkAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { isAdmin: false, supabase };

  const { data: userData } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .single();

  return { isAdmin: userData?.role === "admin", supabase };
}

export async function GET() {
  try {
    const { isAdmin, supabase } = await checkAdmin();
    if (!isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const { data, error } = await supabase
      .from("platform_settings")
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Failed to fetch settings" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const { isAdmin, supabase } = await checkAdmin();
    if (!isAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const body = await request.json();
    const parsed = settingsSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Données invalides", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    // Fetch existing row id
    const { data: existing } = await supabase
      .from("platform_settings")
      .select("id")
      .single();

    let result;
    if (existing?.id) {
      result = await supabase
        .from("platform_settings")
        .update(parsed.data)
        .eq("id", existing.id)
        .select()
        .single();
    } else {
      result = await supabase
        .from("platform_settings")
        .insert(parsed.data)
        .select()
        .single();
    }

    if (result.error) return NextResponse.json({ error: result.error.message }, { status: 400 });

    return NextResponse.json({ data: result.data });
  } catch {
    return NextResponse.json({ error: "Failed to update settings" }, { status: 500 });
  }
}
