// Guardia per `npm run build`: si rifiuta di partire se un server NODO è in
// esecuzione. Motivo: `next build` riscrive .next/ sotto il processo attivo;
// il server continua a servire la vecchia home con chunk che non esistono
// più su disco e i browser esplodono con "Failed to load chunk ..." —
// successo due volte di fila durante lo sviluppo, zero in produzione,
// perché start-server.sh esce prima ("già attivo") senza mai ricostruire.
// Con questa guardia la build manuale è impossibile a server acceso:
// o si ferma tutto, o la build la fa start-server al prossimo avvio.
import { readFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

const APP_PORT = Number(process.env.NODO_APP_PORT ?? 3100);

function pidFileAlive() {
  try {
    const pid = Number(readFileSync(join(process.cwd(), ".server.pid"), "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function portListening(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1", timeout: 400 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

if (pidFileAlive() || (await portListening(APP_PORT))) {
  console.error(
    `[NODO] Build rifiutata: un server NODO è in esecuzione (porta interna ${APP_PORT}).\n` +
      "Riscrivere .next sotto il processo attivo lascia i browser con chunk mancanti\n" +
      '("Failed to load chunk"). Ferma prima il server con `npm run server:stop`,\n' +
      "poi rilancia la build — oppure avvia direttamente `npm run server`,\n" +
      "che ricostruisce da solo quando i sorgenti sono più nuovi del build.",
  );
  process.exit(1);
}
