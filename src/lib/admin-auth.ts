import "server-only";
import { createClient } from "@/lib/supabase/server";

/**
 * Returns the id of the logged-in user if they are an ACTIVE admin
 * (role = admin and not blocked), otherwise null.
 */
export async function getActiveAdminId(): Promise<string | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabase
    .from("users")
    .select("role, is_blocked")
    .eq("id", user.id)
    .maybeSingle();

  return profile?.role === "admin" && profile?.is_blocked === false ? user.id : null;
}
