import http from "node:http";
import https from "node:https";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

const DEV = process.argv.includes("--dev");
// Porta interna di Next: solo loopback, non è mai un indirizzo da condividere.
const APP_PORT = Number(process.env.NODO_APP_PORT ?? 3100);
// Porta pubblica HTTPS: è l'indirizzo da aprire sugli altri PC.
const PROXY_PORT = Number(process.env.NODO_HTTPS_PORT ?? 3443);
// Porta pubblica HTTP: non serve l'app, risponde solo con un redirect a HTTPS.
const HTTP_PORT = Number(process.env.NODO_HTTP_PORT ?? 3000);
const NEXT_HOST = "127.0.0.1";
const PROXY_HOST = "0.0.0.0";

const CERT_FILE = join(process.cwd(), "localhost-cert.pem");
const KEY_FILE = join(process.cwd(), "localhost-key.pem");

/** True se il certificato contiene TUTTI gli IPv4 attuali della macchina nei SAN.
 *  Con IP cambiato (DHCP/rete diversa) il telefono vede un certificato per un
 *  altro indirizzo e rifiuta la connessione: meglio rigenerare subito
 *  (la CA resta la stessa, le installazioni sui dispositivi continuano a valere). */
function certHasCurrentIps(): boolean {
  try {
    const san = new X509Certificate(readFileSync(CERT_FILE)).subjectAltName ?? "";
    const ips = Object.values(os.networkInterfaces())
      .flatMap((list) => list ?? [])
      .filter((info) => info.family === "IPv4" && !info.internal)
      .map((info) => info.address);
    return ips.length > 0 && ips.every((ip) => san.includes(`IP Address:${ip}`));
  } catch {
    return false;
  }
}

function ensureCertificates(): void {
  if (existsSync(CERT_FILE) && existsSync(KEY_FILE) && certHasCurrentIps()) return;
  console.log("[NODO] Certificato TLS assente o con IP non aggiornati: lo (ri)genero ora...");
  const result = spawnSync("bash", [join(process.cwd(), "scripts", "gen-cert.sh")], {
    stdio: "inherit",
  });
  if (result.status !== 0 || !existsSync(CERT_FILE) || !existsSync(KEY_FILE)) {
    console.error("[NODO] Generazione fallita. Rilancia manualmente: npm run cert");
    process.exit(1);
  }
}

function normalizeIp(value: string | undefined): string {
  if (!value) return "unknown";
  return value.startsWith("::ffff:") ? value.slice(7) : value;
}

function startNext(): void {
  const args = DEV
    ? ["./node_modules/next/dist/bin/next", "dev", "-H", NEXT_HOST, "-p", String(APP_PORT)]
    : ["./node_modules/next/dist/bin/next", "start", "-H", NEXT_HOST, "-p", String(APP_PORT)];

  const child = spawn(process.execPath, args, { stdio: "inherit", env: { ...process.env } });

  // Se il proxy esce per un errore (porta occupata) non deve lasciare in giro
  // il Next che ha avviato: senza questo restava un processo orfano.
  process.on("exit", () => {
    if (!child.killed) child.kill("SIGTERM");
  });

  const shutdown = () => {
    child.kill("SIGTERM");
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  child.on("exit", (code) => {
    if (code !== null && code !== 0) {
      console.error(`[NODO] Next.js terminato con codice ${code}`);
    }
    process.exit(code ?? 0);
  });
}

ensureCertificates();

const options = {
  key: readFileSync(KEY_FILE),
  cert: readFileSync(CERT_FILE),
};

const proxy = https.createServer(options, (req, res) => {
  // X-Forwarded-For è impostato da noi: il server può fidarsi perché l'unica
  // via d'ingresso è questo proxy (Next ascolta solo su 127.0.0.1).
  const headers: http.OutgoingHttpHeaders = {
    ...req.headers,
    host: `${NEXT_HOST}:${APP_PORT}`,
    "x-forwarded-for": normalizeIp(req.socket.remoteAddress),
    "x-forwarded-proto": "https",
    "x-forwarded-host": req.headers.host ?? "",
  };

  const proxyReq = http.request(
    {
      hostname: NEXT_HOST,
      port: APP_PORT,
      path: req.url ?? "/",
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on("error", (error) => {
    console.error("[NODO] proxy error:", error.message);
    if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Il server HTTP non è ancora pronto. Riprova tra qualche secondo.");
  });

  req.pipe(proxyReq);
});

// Il traffico WebSocket (hot reload in sviluppo) viaggia in tunnel diretto.
proxy.on("upgrade", (req, socket, head) => {
  const upstream = net.connect(APP_PORT, NEXT_HOST, () => {
    const headerLines = Object.entries(req.headers)
      .map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : value}`)
      .join("\r\n");
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headerLines}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });

  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

const CA_FILE = join(process.cwd(), "nodo-ca.pem");

/** Scarica la CA in chiaro: installarla è il passo che deve funzionare anche
 *  quando il browser non si fida ancora del certificato. */
function sendCaFile(res: http.ServerResponse): void {
  try {
    const pem = readFileSync(CA_FILE);
    res.writeHead(200, {
      "Content-Type": "application/x-x509-ca-cert",
      "Content-Disposition": 'attachment; filename="nodo-ca.crt"',
      "Content-Length": pem.length,
      "Cache-Control": "no-store",
    });
    res.end(pem);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("CA assente: esegui `npm run cert` sul computer del server.\n");
  }
}

function caInstructionsPage(host: string): string {
  const downloadUrl = `http://${host}:${HTTP_PORT}/api/ca`;
  const appUrl = `https://${host}:${PROXY_PORT}`;
  return `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NODO · installa il certificato</title>
<style>
  body{margin:0;padding:32px;background:#0b1220;color:#e8eefc;
    font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  main{max-width:720px;margin:0 auto}
  h1{font-size:24px;margin:0 0 6px}
  h2{font-size:17px;margin:0 0 6px}
  p,li{color:#b9c6e0}
  ol{padding-left:22px}
  a.btn{display:inline-block;margin:14px 0;padding:12px 18px;border-radius:10px;
    background:#3b82f6;color:#fff;text-decoration:none;font-weight:600}
  code{background:#16223a;padding:2px 6px;border-radius:6px;color:#cfe0ff}
  section{background:#111c31;border:1px solid #1e2d4a;border-radius:14px;margin:16px 0;padding:18px}
  small{color:#8fa3c8}
</style>
</head>
<body><main>
  <h1>Installa il certificato di NODO</h1>
  <p>Una volta sola, su questo computer: dopo, il browser apre <code>${appUrl}</code>
     senza avvisi e la condivisione schermo funziona subito.</p>
  <a class="btn" href="${downloadUrl}">Scarica nodo-ca.crt</a>
  <section>
    <h2>Windows</h2>
    <ol>
      <li>Scarica il file con il pulsante qui sopra.</li>
      <li>Doppio clic su <code>nodo-ca.crt</code> → <b>Installa certificato</b> →
          <b>Computer locale</b> → <b>Autorità di certificazione radice attendibili</b>.</li>
      <li>Oppure, PowerShell come amministratore:
          <code>certutil -addstore -f Root .\\nodo-ca.crt</code></li>
      <li>Chiudi e riapri Chrome.</li>
    </ol>
  </section>
  <section>
    <h2>macOS</h2>
    <ol>
      <li>Scarica il file, doppio clic, aggiungilo al portachiavi <b>Sistema</b>.</li>
      <li>Apri <b>Accesso Portachiavi</b> → <b>Sistema</b> → <b>NODO Local CA</b> →
          <b>Mostra info</b> → <b>Fidati</b> → <b>Usa sempre</b>.</li>
      <li>Oppure, sul Mac del server: <code>npm run cert:trust</code>.</li>
    </ol>
  </section>
  <section>
    <h2>Firefox</h2>
    <p>Firefox usa un archivio suo: <b>Impostazioni → Privacy e sicurezza → Certificati →
       Autorità → Importa</b> e scegli il file scaricato.</p>
  </section>
  <section>
    <h2>Telefono (Android / iPhone)</h2>
    <ol>
      <li>Assicurati che il telefono sia sulla <b>stessa Wi-Fi</b> del computer con NODO
          (non con i dati mobili) e che NODO sia avviato con <code>npm run server</code>.</li>
    </ol>
    <p><b>Android:</b> scarica il file qui sopra, poi <b>Impostazioni → Sicurezza →
       Installa certificato → Certificato CA</b>: scegli <code>nodo-ca.crt</code> e conferma.
       In alternativa, la prima volta apri l'indirizzo HTTPS e tocca
       <b>Avanzate → Procedi</b>: entri subito, ma l'avviso torna a ogni visita.</p>
    <p><b>iPhone/iPad:</b> scarica il file: iOS lo tratta come profilo —
       <b>Impostazioni → Profilo scaricato → Installa</b>, poi
       <b>Impostazioni → Generali → Info → Attendibilità certificati</b> e attiva
       <b>NODO Local CA</b>. In alternativa, alla prima visita tocca
       <b>Mostra dettagli → visita il sito</b>.</p>
    <p>E ti serve il <b>link con token</b> (pulsante <i>Condividi URL</i> su un computer
       già accoppiato): aprendo l'indirizzo nudo il telefono resta alla schermata
       di accoppiamento.</p>
  </section>
  <p><a href="${appUrl}">Apri NODO</a> · <small>La CA è pubblica e vale 10 anni;
     la chiave privata resta sul computer del server.</small></p>
</main></body>
</html>`;
}

/**
 * Porta HTTP pubblica: qui NON si redirige tutto, altrimenti il certificato
 * sarebbe impossibile da scaricare (l'avviso HTTPS blocca il download).
 * Restano in chiaro solo la CA e la sua pagina di istruzioni.
 */
function handleHttpPort(req: http.IncomingMessage, res: http.ServerResponse): void {
  const path = (req.url ?? "/").split("?")[0];
  const host = (req.headers.host ?? "").replace(/:\d+$/, "") || "localhost";

  if (path === "/api/ca") {
    sendCaFile(res);
    return;
  }
  if (path === "/ca" || path === "/ca/") {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(caInstructionsPage(host));
    return;
  }
  redirectToHttps(req, res);
}

/** Risposta unica per ogni indirizzo sbagliato: 301 verso l'HTTPS giusto. */
function redirectToHttps(req: http.IncomingMessage, res: http.ServerResponse): void {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "") || "localhost";
  const target = `https://${host}:${PROXY_PORT}${req.url ?? "/"}`;
  res.writeHead(301, { Location: target, "Cache-Control": "no-store" });
  res.end(`NODO usa HTTPS: ${target}\n`);
}

/**
 * Una porta che parla due protocolli: TLS verso `tlsServer`, HTTP in chiaro
 * verso `plainServer`. Il primo byte di un handshake TLS è sempre 0x16
 * (record "handshake"), quindi basta sbirciarlo per smistare la connessione.
 *
 * Serve per due motivi: un browser a cui si digita "IP:porta" prova prima
 * HTTP (una porta solo-TLS chiude la connessione e resta una pagina bianca) e
 * chi apre `https://localhost:3000` trova il certificato invece di un
 * ERR_SSL_PROTOCOL_ERROR.
 */
function listenUnified(
  port: number,
  tlsServer: https.Server,
  plainServer: http.Server,
  options: { required?: boolean; onListening?: () => void } = {},
): void {
  const server = net.createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("readable", () => {
      const first = socket.read(1) as Buffer | null;
      if (!first || first.length === 0) {
        socket.destroy();
        return;
      }
      socket.unshift(first);
      if (first[0] === 0x16) {
        tlsServer.emit("connection", socket);
      } else {
        plainServer.emit("connection", socket);
      }
    });
  });

  server.on("error", (error) => {
    const message = (error as Error).message;
    if (options.required) {
      // Senza la porta HTTPS non c'è nessun NODO raggiungibile: meglio
      // fermarsi con un messaggio chiaro che restare "avviati" a metà.
      console.error(`[NODO] Porta ${port} non disponibile (${message}).`);
      console.error("[NODO] Chiudi il processo che la occupa (per esempio `npm run dev`) e riavvia.");
      process.exit(1);
    }
    console.warn(`[NODO] Porta ${port} occupata (${message}): salto il redirect su ${port}.`);
    console.warn(`[NODO] L'app resta raggiungibile su https://<ip>:` + PROXY_PORT);
  });

  server.listen(port, PROXY_HOST, options.onListening);
}

listenUnified(PROXY_PORT, proxy, http.createServer(redirectToHttps), {
  required: true,
  onListening: () => {
  const urls = Object.entries(os.networkInterfaces())
    .flatMap(([, list]) => list ?? [])
    .filter((info) => info.family === "IPv4" || (info.family as unknown) === 4)
    .filter((info) => !info.internal)
    .map((info) => `https://${info.address}:${PROXY_PORT}`);

    console.log(`[NODO] Proxy HTTPS sulla porta ${PROXY_PORT} (modalità ${DEV ? "sviluppo" : "produzione"})`);
    console.log(`[NODO] Porta ${HTTP_PORT}: nessuna app, solo redirect a HTTPS`);
    console.log("[NODO] Apri uno di questi indirizzi dagli altri dispositivi:");
    for (const url of urls) console.log("  -", url);
    console.log("[NODO] Avviso del certificato? Installa nodo-ca.pem una volta sola (vedi README).");
  },
});

// La vecchia porta HTTP serve la CA in chiaro e, per tutto il resto, risponde
// 301 anche in TLS: chi digita "https://localhost:3000" viene portato all'app.
listenUnified(HTTP_PORT, https.createServer(options, redirectToHttps), http.createServer(handleHttpPort));

startNext();
