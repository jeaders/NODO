/**
 * All'avvio del server (runtime Node) crea subito il token se manca:
 * senza, il file compariva solo alla prima richiesta di accoppiamento, e
 * chi cancellava data/nodo-token e riavviava vedeva "non rigenerato" finché
 * qualcuno non apriva la pagina. Con questo, il file esiste dal boot.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getAppToken } = await import("./lib/auth");
  getAppToken();
}
