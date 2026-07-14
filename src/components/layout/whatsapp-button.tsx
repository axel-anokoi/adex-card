const DEFAULT_MESSAGE = "Bonjour ! J'ai besoin d'aide concernant une commande";

export function WhatsAppButton({ phone }: { phone: string }) {
  const digits = phone.replace(/\D/g, "");
  const href = `https://wa.me/${digits}?text=${encodeURIComponent(DEFAULT_MESSAGE)}`;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Discuter sur WhatsApp"
      className="group fixed bottom-6 right-6 z-50 flex h-14 w-14 items-center justify-center rounded-full transition-transform hover:scale-110"
      style={{ background: "#25D366", boxShadow: "0 4px 20px rgba(37,211,102,0.5)" }}
    >
      <span
        className="absolute inset-0 rounded-full animate-ping"
        style={{ background: "#25D366", opacity: 0.5 }}
      />
      <svg viewBox="0 0 32 32" className="relative h-7 w-7 fill-white">
        <path d="M16.004 3C9.377 3 4 8.373 4 15c0 2.386.7 4.607 1.908 6.474L4 29l7.72-1.876A11.93 11.93 0 0 0 16.004 27C22.63 27 28 21.627 28 15S22.63 3 16.004 3Zm0 21.75a9.7 9.7 0 0 1-4.95-1.354l-.355-.21-4.583 1.114 1.128-4.463-.232-.367A9.706 9.706 0 0 1 5.25 15c0-5.93 4.824-10.75 10.754-10.75S26.75 9.07 26.75 15 21.934 24.75 16.004 24.75Zm5.6-7.36c-.307-.154-1.816-.897-2.098-1-.281-.103-.486-.154-.69.154-.204.307-.79 1-.97 1.205-.178.205-.357.23-.664.077-.307-.154-1.296-.478-2.469-1.523-.913-.814-1.53-1.82-1.71-2.127-.178-.307-.019-.473.135-.626.139-.138.307-.36.46-.54.154-.18.205-.307.307-.512.103-.205.051-.384-.026-.538-.077-.154-.69-1.663-.946-2.28-.249-.598-.502-.517-.69-.527l-.588-.01c-.205 0-.538.077-.82.384-.281.307-1.075 1.05-1.075 2.56 0 1.51 1.1 2.97 1.253 3.174.154.205 2.166 3.31 5.25 4.64.734.317 1.306.506 1.752.648.736.234 1.406.201 1.936.122.59-.088 1.816-.743 2.073-1.46.256-.717.256-1.332.18-1.46-.077-.128-.282-.205-.589-.36Z" />
      </svg>
    </a>
  );
}
