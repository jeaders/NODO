#!/usr/bin/env bash
# Avvia SOLO l'helper di input nativo, senza server NODO.
#
# Serve su ogni PC che deve essere controllato da remoto ma NON ospita il
# server (lì lo avvia già start-server.sh). Esempi:
#   - PC2 apre NODO dal browser (https://IP:3443/?token=...) ma il server
#     sta su PC1: senza helper, chi guarda PC2 muove solo il cursore nella
#     pagina, non il mouse vero.
#
# Il token arriva da, in ordine: $NODO_TOKEN, data/nodo-token,
# helper/token.txt, oppure viene chiesto e salvato in data/nodo-token.
set -uo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR" || exit 1

pause_on_exit() {
    if [ -t 0 ] && [ -t 1 ]; then
        echo ""
        echo "Premi Invio per chiudere questa finestra (l'helper resta attivo)..."
        read -r _ || true
    fi
}
trap pause_on_exit EXIT

if ! command -v node >/dev/null 2>&1; then
    echo "ERRORE: Node.js non trovato. Installa Node >= 20 da https://nodejs.org"
    exit 1
fi

# --- Dipendenze helper ---
if [ ! -d "$PROJECT_DIR/helper/node_modules" ]; then
    echo "Installazione dipendenze helper..."
    npm --prefix "$PROJECT_DIR/helper" install || { echo "ERRORE: npm install helper fallito."; exit 1; }
fi

# --- Iniettore nativo (solo macOS) ---
if [ "$(uname -s)" = "Darwin" ] && [ ! -x "$PROJECT_DIR/helper/nodo-input" ]; then
    echo "Compilazione dell'iniettore nativo..."
    bash "$PROJECT_DIR/helper/build-native.sh" || { echo "ERRORE: compilazione helper fallita."; exit 1; }
fi

# --- Token ---
TOKEN="${NODO_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -f "$PROJECT_DIR/data/nodo-token" ]; then
    TOKEN="$(tr -d ' \t\r\n' < "$PROJECT_DIR/data/nodo-token")"
fi
if [ -z "$TOKEN" ] && [ -f "$PROJECT_DIR/helper/token.txt" ]; then
    TOKEN="$(tr -d ' \t\r\n' < "$PROJECT_DIR/helper/token.txt")"
fi
if [ -z "$TOKEN" ]; then
    echo "Nessun token trovato. Incolla il token NODO (è nel link condiviso:"
    echo "https://IP-del-server:3443/?token=QUESTO-PARTE):"
    IFS= read -r TOKEN || TOKEN=""
    TOKEN="$(printf '%s' "$TOKEN" | tr -d ' \t\r\n')"
fi
if [ -z "$TOKEN" ]; then
    echo "ERRORE: token mancante. Copia il link da NODO sul PC server (pulsante Condividi URL)"
    echo "e incolla qui la parte dopo ?token= ; senza token l'helper rifiuta ogni input."
    exit 1
fi
export NODO_TOKEN="$TOKEN"
mkdir -p "$PROJECT_DIR/data"
# Salvalo anche su disco (600): al prossimo avvio non serve reinserirlo e
# l'helper lo rilegge da solo se lo cambi.
(umask 077; printf '%s' "$TOKEN" > "$PROJECT_DIR/data/nodo-token")

# --- Già attivo? ---
if curl -s --max-time 1 http://127.0.0.1:8899/health >/dev/null 2>&1; then
    echo "Helper già attivo su 127.0.0.1:8899."
    curl -s --max-time 2 -H "X-Nodo-Token: $TOKEN" http://127.0.0.1:8899/selftest || true
    echo ""
    exit 0
fi

echo "Avvio helper su http://127.0.0.1:8899 ..."
nohup node "$PROJECT_DIR/helper/input-agent.mjs" > "$PROJECT_DIR/.helper.log" 2>&1 &
echo "$!" > "$PROJECT_DIR/.helper.pid"

for _ in $(seq 1 20); do
    if curl -s --max-time 1 http://127.0.0.1:8899/health >/dev/null 2>&1; then
        echo "Helper attivo. Self-test:"
        RESULT="$(curl -s --max-time 3 -H "X-Nodo-Token: $TOKEN" http://127.0.0.1:8899/selftest || true)"
        echo "  $RESULT"
        case "$RESULT" in
            *'"trusted":false'*)
                echo ""
                echo "ATTENZIONE (macOS): manca il permesso Accessibilità."
                echo "  1. Si apre ora il pannello Privacy e Sicurezza > Accessibilità."
                echo "  2. Abilita il Terminale (o questa app) e poi riavvia l'helper."
                open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility" 2>/dev/null || true
                ;;
        esac
        echo ""
        echo "Ora chi guarda questo schermo da NODO può muovere mouse e tastiera veri."
        echo "Per fermarlo: kill \"\$(cat .helper.pid)\"  (log: .helper.log)"
        exit 0
    fi
    sleep 0.5
done

echo "ERRORE: l'helper non ha risposto. Log:"
cat "$PROJECT_DIR/.helper.log" 2>/dev/null || true
exit 1
