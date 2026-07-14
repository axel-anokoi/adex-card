import { Header } from "@/components/layout/header";
import { Footer } from "@/components/layout/footer";
import { WhatsAppButton } from "@/components/layout/whatsapp-button";
import { CartProvider } from "@/context/CartContext";
import { createClient } from "@/lib/supabase/server";

const DEFAULT_CONTACT_PHONE = "+225 07 05 89 80 80";

async function getContactPhone() {
  try {
    const supabase = await createClient();
    const { data } = await supabase
      .from("platform_settings")
      .select("contact_phone")
      .single();
    return data?.contact_phone ?? DEFAULT_CONTACT_PHONE;
  } catch {
    return DEFAULT_CONTACT_PHONE;
  }
}

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const contactPhone = await getContactPhone();

  return (
    <CartProvider>
      <div className="relative z-10 flex min-h-full flex-col">
        <Header />
        <main className="flex-1 pt-16">{children}</main>
        <Footer />
        <WhatsAppButton phone={contactPhone} />
      </div>
    </CartProvider>
  );
}
