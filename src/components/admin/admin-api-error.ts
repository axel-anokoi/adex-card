// Turns a failed admin API response into a clear French message.
// Server messages are only trusted for 409 (business rules written in French
// by our routes, e.g. « Stock insuffisant »); other statuses get a fixed message
// so that raw or English technical errors never reach the UI.

export interface AdminApiErrorBody {
  error?: unknown;
  status?: unknown;
  [key: string]: unknown;
}

export async function readJsonSafe(res: Response): Promise<AdminApiErrorBody | null> {
  try {
    return (await res.json()) as AdminApiErrorBody;
  } catch {
    return null;
  }
}

function serverMessage(body: AdminApiErrorBody | null): string | null {
  return body && typeof body.error === "string" && body.error.trim() ? body.error.trim() : null;
}

export function describeAdminApiError(
  status: number,
  body: AdminApiErrorBody | null,
  options: { conflictFallback?: string; retryAfter?: string | null } = {},
): string {
  switch (status) {
    case 400:
      return "Requête refusée par le serveur (données invalides). Actualisez la page puis réessayez.";
    case 401:
    case 403:
      return "Accès refusé : votre session a expiré ou vos droits sont insuffisants. Reconnectez-vous.";
    case 404:
      return "Élément introuvable. Actualisez la page.";
    case 409:
      return (
        serverMessage(body) ??
        options.conflictFallback ??
        "Action refusée : l'état actuel de la commande ne le permet pas."
      );
    case 429: {
      const seconds = Number(options.retryAfter);
      const wait =
        Number.isFinite(seconds) && seconds > 0
          ? ` Réessayez dans ${Math.ceil(seconds / 60)} min.`
          : " Patientez quelques minutes avant de réessayer.";
      return `Trop de tentatives en peu de temps.${wait}`;
    }
    case 503:
      return "Service momentanément indisponible. Réessayez dans quelques instants ; si le problème persiste, prévenez l'équipe technique.";
    default:
      return status >= 500
        ? "Erreur du serveur. Réessayez ; si le problème persiste, prévenez l'équipe technique."
        : "L'action n'a pas abouti. Réessayez.";
  }
}

export type AdminActionResult =
  | { ok: true; body?: AdminApiErrorBody | null }
  | { ok: false; status: number; message: string; body?: AdminApiErrorBody | null };

/** Sends a JSON admin request and normalises the outcome. Never throws. */
export async function adminRequest(
  url: string,
  init: { method: string; body?: unknown },
  options: { conflictFallback?: string } = {},
): Promise<AdminActionResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return { ok: false, status: 0, message: "Connexion impossible. Vérifiez votre réseau puis réessayez." };
  }
  const body = await readJsonSafe(res);
  if (res.ok) return { ok: true, body };
  return {
    ok: false,
    status: res.status,
    body,
    message: describeAdminApiError(res.status, body, {
      ...options,
      retryAfter: res.headers.get("Retry-After"),
    }),
  };
}
