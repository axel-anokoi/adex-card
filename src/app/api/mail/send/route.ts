import { NextResponse } from "next/server";
import { z } from "zod";
import { sendMail } from "@/lib/mail";
import { createClient } from "@/lib/supabase/server";
import { RATE_LIMITS, hitRateLimit } from "@/lib/rate-limit";

// Generic mail endpoint. It was an open relay (anyone could send any email
// from the shop's domain, with nodemailer attachments able to read server
// files or fetch URLs). No page of the app calls it: it is now restricted to
// active admins, plain text/HTML only, a single recipient, no attachments.
const mailSchema = z.object({
  to: z.string().email().max(254),
  subject: z.string().min(1).max(200),
  text: z.string().min(1).max(20_000),
  html: z.string().max(50_000).optional(),
}).strict();

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { data: profile } = await supabase
      .from("users")
      .select("role, is_blocked")
      .eq("id", user.id)
      .single();
    if (profile?.role !== "admin" || profile?.is_blocked !== false) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const parsed = mailSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    // S4-01: rate limit + trace of each send (author, recipient domain only)
    const rl = await hitRateLimit("admin_mail:user", user.id, RATE_LIMITS.adminMailPerAdmin);
    if (rl !== "allowed") {
      return NextResponse.json(
        { error: rl === "limited" ? "Too many emails" : "Service unavailable" },
        { status: rl === "limited" ? 429 : 503 },
      );
    }
    console.info("admin mail/send", { admin: user.id, toDomain: parsed.data.to.split("@")[1] });

    const result = await sendMail(parsed.data);
    return NextResponse.json({ message: "Email sent successfully", ...result }, { status: 200 });
  } catch {
    // sendMail logs the transport error itself; never echo it to the caller
    return NextResponse.json({ error: "An error occurred while sending the email" }, { status: 500 });
  }
}
