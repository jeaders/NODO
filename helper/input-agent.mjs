import { execFileSync, spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 8899;
// Versione del PROTOCOLLO helper↔app. Va tenuta allineata a
// EXPECTED_HELPER_VERSION in src/lib/client/api.ts: se l'app vede una
// versione diversa lo dice in UI, invece di far finta che il controllo
// funzioni con un helper vecchio. Bump quando cambia il formato eventi.
const HELPER_VERSION = "1.1.0";
const HERE = dirname(fileURLToPath(import.meta.url));
// Iniettore nativo scritto per NODO (CoreGraphics). nut.js non è utilizzabile
// su questa macchina: il binario precompilato viene rifiutato dalla policy di
// sistema e l'import resta appeso per sempre.
const NATIVE_BIN = join(HERE, "nodo-input");
const IS_MAC = process.platform === "darwin";

// ---------------------------------------------------------------------------
// Sicurezza: l'helper muove il mouse e la tastiera REALI della macchina.
// Accetta solo origini di rete locale/privata e richiede il token condiviso
// dell'app (stesso valore di data/nodo-token del server).
// ---------------------------------------------------------------------------
const PRIVATE_ORIGIN =
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/i;

const TOKEN_FILE = join(dirname(HERE), "data", "nodo-token");
const TOKEN_HELPER_FILE = join(HERE, "token.txt");

function loadToken() {
  const fromEnv = process.env.NODO_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const candidates = [
    process.env.NODO_TOKEN_FILE?.trim() ? join(process.env.NODO_TOKEN_FILE.trim()) : null,
    TOKEN_FILE,
    TOKEN_HELPER_FILE,
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const stored = readFileSync(file, "utf8").trim();
      if (stored) return stored;
    } catch {
      // prova il percorso successivo
    }
  }
  return null;
}

// Il token va RICARICATO, non letto una volta all'avvio: su un PC client
// l'helper parte prima ancora di conoscere il token (arriva dal link di
// accoppiamento); con la lettura una-tantum rifiutava ogni input per sempre.
let cachedToken = null;
let cachedTokenAt = 0;
function currentToken() {
  const now = Date.now();
  if (cachedToken !== null && now - cachedTokenAt < 2000) return cachedToken;
  cachedToken = loadToken();
  cachedTokenAt = now;
  return cachedToken;
}

function isAllowedOrigin(origin) {
  if (typeof origin !== "string" || origin.length === 0) return false;
  return PRIVATE_ORIGIN.test(origin);
}

function tokenMatches(req) {
  const expected = currentToken();
  if (!expected) return false;
  const provided = req.headers["x-nodo-token"];
  if (typeof provided !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  // Niente Origin = client non-browser (curl, script locali): non è un
  // contesto web, quindi niente CORS/whitelist — ma /input e /selftest
  // restano protetti dal token. Prima i curl del README davano 403.
  // Con Origin presente (browser) vale la whitelist delle reti private:
  // è quella che ferma i siti malevoli via DNS-rebinding.
  if (typeof origin !== "string" || origin.length === 0) return true;
  if (!isAllowedOrigin(origin)) return false;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Nodo-Token");
  res.setHeader("Access-Control-Max-Age", "600");
  return true;
}

let screenW = 0;
let screenH = 0;
let ready = false;
let nativeProcess = null;
let nut = null;

function nativeCall(mode) {
  const output = execFileSync(NATIVE_BIN, [mode], { encoding: "utf8", timeout: 5000 });
  return JSON.parse(String(output).trim());
}

function startNative() {
  nativeProcess = spawn(NATIVE_BIN, ["run"], { stdio: ["pipe", "inherit", "inherit"] });
  nativeProcess.on("exit", (code) => {
    console.warn(`[NODO-HELPER] Iniettore nativo terminato (codice ${code}).`);
    nativeProcess = null;
  });
  nativeProcess.stdin.on("error", () => {
    // se il binario muore, la write fallisce: viene gestita dal chiamante
  });
}

function sendNative(payload) {
  if (!nativeProcess || !nativeProcess.stdin.writable) return false;
  nativeProcess.stdin.write(`${JSON.stringify(payload)}\n`);
  return true;
}

const NUT_BUTTONS = ["LEFT", "MIDDLE", "RIGHT"];
const NUT_KEY_BY_CODE = {
  KeyA: "A", KeyB: "B", KeyC: "C", KeyD: "D", KeyE: "E", KeyF: "F", KeyG: "G",
  KeyH: "H", KeyI: "I", KeyJ: "J", KeyK: "K", KeyL: "L", KeyM: "M", KeyN: "N",
  KeyO: "O", KeyP: "P", KeyQ: "Q", KeyR: "R", KeyS: "S", KeyT: "T", KeyU: "U",
  KeyV: "V", KeyW: "W", KeyX: "X", KeyY: "Y", KeyZ: "Z",
  Digit0: "Num0", Digit1: "Num1", Digit2: "Num2", Digit3: "Num3", Digit4: "Num4",
  Digit5: "Num5", Digit6: "Num6", Digit7: "Num7", Digit8: "Num8", Digit9: "Num9",
  Space: "Space", Enter: "Enter", Backspace: "Backspace", Tab: "Tab", Escape: "Escape",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  ControlLeft: "LeftControl", ControlRight: "RightControl",
  ShiftLeft: "LeftShift", ShiftRight: "RightShift",
  AltLeft: "LeftAlt", AltRight: "RightAlt",
  MetaLeft: "LeftSuper", MetaRight: "RightSuper",
};

/** Fallback per Windows/Linux, dove nut.js funziona. */
async function applyWithNut(payload) {
  const { mouse, keyboard, Button, Key, Point } = nut;
  const button = Button[NUT_BUTTONS[payload.button ?? 0]] ?? Button.LEFT;
  const point = new Point(
    Math.round(Math.min(1, Math.max(0, payload.x ?? 0)) * screenW),
    Math.round(Math.min(1, Math.max(0, payload.y ?? 0)) * screenH),
  );

  switch (payload.type) {
    case "mousemove":
      await mouse.setPosition(point);
      break;
    case "mousedown":
      await mouse.setPosition(point);
      await mouse.pressButton(button);
      break;
    case "mouseup":
      await mouse.setPosition(point);
      await mouse.releaseButton(button);
      break;
    case "click":
      await mouse.setPosition(point);
      await mouse.click(button);
      break;
    case "dblclick":
      await mouse.setPosition(point);
      await mouse.doubleClick(button);
      break;
    case "wheel": {
      await mouse.setPosition(point);
      const delta = Number(payload.deltaY ?? 0);
      if (delta !== 0) {
        const amount = Math.min(10, Math.max(1, Math.round(Math.abs(delta) / 100)));
        if (delta > 0) await mouse.scrollDown(amount);
        else await mouse.scrollUp(amount);
      }
      break;
    }
    case "keydown": {
      const name = NUT_KEY_BY_CODE[payload.code];
      if (name && Key[name] !== undefined) {
        const mods = [];
        if (payload.ctrlKey) mods.push(Key.LeftControl);
        if (payload.altKey) mods.push(Key.LeftAlt);
        if (payload.shiftKey) mods.push(Key.LeftShift);
        if (payload.metaKey) mods.push(Key.LeftSuper);
        await keyboard.pressKey(...mods, Key[name]).catch(() => {});
        if (mods.length === 0) await keyboard.releaseKey(Key[name]).catch(() => {});
      } else if (typeof payload.key === "string" && payload.key.length === 1) {
        await keyboard.type(payload.key).catch(() => {});
      }
      break;
    }
    case "keyup": {
      const name = NUT_KEY_BY_CODE[payload.code];
      if (name && Key[name] !== undefined) await keyboard.releaseKey(Key[name]).catch(() => {});
      if (!payload.ctrlKey) await keyboard.releaseKey(Key.LeftControl).catch(() => {});
      if (!payload.altKey) await keyboard.releaseKey(Key.LeftAlt).catch(() => {});
      if (!payload.shiftKey) await keyboard.releaseKey(Key.LeftShift).catch(() => {});
      if (!payload.metaKey) await keyboard.releaseKey(Key.LeftSuper).catch(() => {});
      break;
    }
    case "text":
      if (payload.text) await keyboard.type(String(payload.text)).catch(() => {});
      break;
    case "releaseall":
      // Chi esce dal controllo (toggle, Esc, perdita di focus) rilascia qui
      // pulsanti e modificatori: senza, sul remoto restano premuti.
      for (const name of NUT_BUTTONS) {
        try { await mouse.releaseButton(Button[name]); } catch { /* già rilasciato */ }
      }
      for (const name of ["LeftControl", "RightControl", "LeftAlt", "RightAlt", "LeftShift", "RightShift", "LeftSuper", "RightSuper"]) {
        try { await keyboard.releaseKey(Key[name]); } catch { /* già rilasciato */ }
      }
      break;
    default:
      break;
  }
}

async function handleInput(payload) {
  if (IS_MAC) {
    if (!sendNative(payload)) throw new Error("iniettore nativo non attivo");
    return;
  }
  if (!nut) throw new Error("backend non pronto");
  await applyWithNut(payload);
}

function selfTest() {
  if (!IS_MAC) {
    return { ok: true, version: HELPER_VERSION, backend: "nut.js", trusted: true, screen: { width: screenW, height: screenH } };
  }
  try {
    const check = nativeCall("check");
    const position = nativeCall("position");
    const trusted = Boolean(check.trusted);
    return {
      ok: trusted,
      version: HELPER_VERSION,
      backend: "coregraphics",
      trusted,
      position,
      screen: { width: screenW, height: screenH },
      hint: trusted
        ? null
        : "macOS: Impostazioni di Sistema > Privacy e Sicurezza > Accessibilita: abilita il terminale che avvia NODO, poi riavvia l'helper.",
    };
  } catch (error) {
    return { ok: false, version: HELPER_VERSION, backend: "coregraphics", error: String(error?.message ?? error) };
  }
}

async function initBackend() {
  if (IS_MAC) {
    if (!existsSync(NATIVE_BIN)) {
      console.log("[NODO-HELPER] Iniettore nativo assente: lo compilo ora...");
      execFileSync("bash", [join(HERE, "build-native.sh")], { stdio: "inherit" });
    }
    const info = nativeCall("screen");
    screenW = Number(info.width) || 1920;
    screenH = Number(info.height) || 1080;
    console.log(`[NODO-HELPER] Schermo rilevato: ${screenW}x${screenH} punti`);
    startNative();
    const check = nativeCall("check");
    if (!check.trusted) {
      console.warn(
        "[NODO-HELPER] ATTENZIONE: permesso Accessibilita NON concesso. " +
          "Impostazioni di Sistema > Privacy e Sicurezza > Accessibilita, abilita il terminale che lancia NODO.",
      );
    }
    return;
  }

  nut = await import("@nut-tree-fork/nut-js");
  screenW = await nut.screen.width();
  screenH = await nut.screen.height();
  nut.mouse.config.autoDelayMs = 0;
  nut.keyboard.config.autoDelayMs = 0;
  console.log(`[NODO-HELPER] Schermo rilevato: ${screenW}x${screenH}`);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        req.destroy();
        reject(new Error("payload troppo grande"));
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("JSON non valido"));
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const corsAllowed = applyCors(req, res);

  if (req.method === "OPTIONS") {
    res.writeHead(corsAllowed ? 204 : 403);
    res.end();
    return;
  }

  if (!corsAllowed) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end('{"ok":false,"error":"origine non ammessa"}');
    return;
  }

  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        ready,
        version: HELPER_VERSION,
        // Solo un booleano: dice se l'helper può accettare input, senza
        // mai esporre il token vero e proprio.
        hasToken: Boolean(currentToken()),
        backend: IS_MAC ? "coregraphics" : "nut.js",
        screen: { width: screenW, height: screenH },
      }),
    );
    return;
  }

  if (req.method === "GET" && req.url === "/selftest") {
    if (!tokenMatches(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end('{"ok":false,"error":"token mancante o non valido"}');
      return;
    }
    const result = selfTest();
    res.writeHead(result.ok ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify(result));
    return;
  }

  if (req.method === "POST" && req.url === "/input") {
    if (!tokenMatches(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end('{"ok":false,"error":"token mancante o non valido"}');
      return;
    }
    if (!ready) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end('{"ok":false,"error":"non pronto"}');
      return;
    }
    try {
      const body = await readBody(req);
      await handleInput(body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(e?.message ?? e) }));
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end('{"error":"non trovato"}');
});

// Prima si ascolta, poi si prepara il backend: così /health risponde subito e
// l'app capisce che l'helper c'è anche mentre sta compilando o caricando.
server.listen(PORT, "127.0.0.1", async () => {
  console.log(`[NODO-HELPER] In ascolto su http://127.0.0.1:${PORT}`);
  if (!currentToken()) {
    console.warn(
      "[NODO-HELPER] Nessun token trovato (per ora): /input rifiuterà le richieste. " +
        "Avvia prima il server NODO (crea data/nodo-token), imposta NODO_TOKEN, " +
        "oppure crea data/nodo-token con il token del link condiviso. Il token viene riletto periodicamente.",
    );
  }
  try {
    await initBackend();
    ready = true;
    console.log("[NODO-HELPER] Input di sistema REALE attivo.");
  } catch (error) {
    ready = false;
    console.error(`[NODO-HELPER] Backend non inizializzato: ${error?.message ?? error}`);
  }
  console.log(
    "[NODO-HELPER] Accetto solo origini locali/private con token valido. " +
      "macOS: serve il permesso Accessibilita per il terminale che esegue lo script.",
  );
});
