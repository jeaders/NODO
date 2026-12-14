const TOKEN_KEY = "nodo-token-v1";

/**
 * Versione del protocollo helper↔app attesa da questa build.
 * Deve combaciare con HELPER_VERSION in helper/input-agent.mjs:
 * l'helper standalone può restare vecchio su un PC client e l'UI lo segnala.
 */
export const EXPECTED_HELPER_VERSION = "1.1.0";

let memoryToken: string | null = null;

export function storedToken(): string | null {
  if (memoryToken) return memoryToken;
  try {
    memoryToken = window.localStorage.getItem(TOKEN_KEY);
  } catch {
    memoryToken = null;
  }
  return memoryToken;
}

export function saveToken(token: string): void {
  memoryToken = token;
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    console.warn("[NODO] localStorage non disponibile: il token vale per questa scheda.");
  }
}

export function clearToken(): void {
  memoryToken = null;
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // niente da fare
  }
}

/** fetch con il token condiviso nell'header e i cookie di sessione. */
export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = storedToken();
  if (token) headers.set("X-Nodo-Token", token);
  return fetch(input, { ...init, headers, credentials: "same-origin" });
}
