#!/usr/bin/env bash
set -uo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$PROJECT_DIR/.server.pid"
PGID_FILE="$PROJECT_DIR/.server.pid.pgid"
LOG_FILE="$PROJECT_DIR/.server.log"
HELPER_LOG="$PROJECT_DIR/.helper.log"
HELPER_PID_FILE="$PROJECT_DIR/.helper.pid"

source "$PROJECT_DIR/nodo-env.sh"

# Le NODO_* possono arrivare da .env, dall'ambiente o dai valori predefiniti.
nodo_load_env_file "$PROJECT_DIR/.env"
HTTP_PORT="${NODO_HTTP_PORT:-3000}"
HTTPS_PORT="${NODO_HTTPS_PORT:-3443}"
APP_PORT="${NODO_APP_PORT:-3100}"

# Esportate di proposito: https-proxy.ts e le rotte Next leggono process.env,
# non le variabili di questa shell. Senza export una porta personalizzata
# restava sulle 3443 mentre l'app ne annunciava un'altra.
export NODO_HTTP_PORT="$HTTP_PORT"
export NODO_HTTPS_PORT="$HTTPS_PORT"
export NODO_APP_PORT="$APP_PORT"
export NODO_HTTPS_URL="https://localhost:$HTTPS_PORT"

INTERACTIVE=0
if [ -t 0 ] && [ -t 1 ]; then
    INTERACTIVE=1
fi

pause_on_exit() {
    if [ "$INTERACTIVE" = "1" ]; then
        echo ""
        echo "Premi Invio per chiudere..."
        read -r _ || true
    fi
}
trap pause_on_exit EXIT

# --- Server già attivo? ---
if [ -f "$PID_FILE" ]; then
    PID=$(cat "$PID_FILE" 2>/dev/null || echo "")
    if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
        echo "Server già attivo (PID: $PID)"
        echo "  HTTPS: https://localhost:$HTTPS_PORT"
        echo "  HTTP:  http://localhost:$HTTP_PORT (solo redirect a HTTPS)"
        apri_browser "$NODO_HTTPS_URL"
        exit 0
    fi
    rm -f "$PID_FILE" "$PGID_FILE"
fi

# --- Porte già occupate (es. `npm run dev` lasciato aperto) ---
# L'avvio deve accorgersene subito: senza HTTPS non c'è nessun NODO, e un dev
# server sulla 3000 farebbe partire tutto "a metà".
check_ports_free() {
    local port pids pid cmd found=0
    command -v lsof >/dev/null 2>&1 || return 0
    for port in "$HTTP_PORT" "$HTTPS_PORT" "$APP_PORT"; do
        pids=$(lsof -nP -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null || true)
        [ -z "$pids" ] && continue
        for pid in $pids; do
            cmd=$(ps -o command= -p "$pid" 2>/dev/null || true)
            # Un NODO già nostro non è un conflitto: viene gestito dal PID file.
            case "$cmd" in
                *https-proxy.ts*) continue ;;
            esac
            found=1
            echo "ERRORE: la porta $port è già occupata da un altro processo (PID $pid)."
            echo "  $cmd"
        done
    done
    [ "$found" = "1" ] || return 0
    echo ""
    echo "Chiudilo e riprova:"
    echo "  - dev server di Next:  Ctrl+C nel suo terminale, oppure:  kill <PID>"
    echo "  - un altro NODO:       ./stop-server.sh"
    echo "  - porte diverse:       NODO_HTTP_PORT=3001 NODO_HTTPS_PORT=3444 ./start-server.sh"
    return 1
}

if ! check_ports_free; then
    exit 1
fi

# --- Node >= 20.9 ---
if ! nodo_setup_path; then
    echo "ERRORE: Node.js >= 20.9.0 non trovato."
    echo "Next.js 16 richiede Node 20.9 o superiore."
    echo "Node trovato: $(node --version 2>/dev/null || echo 'nessuno')"
    echo ""
    echo "Se usi nvm: source ~/.nvm/nvm.sh && nvm use 22"
    exit 1
fi

echo "Node: $(node --version) ($(command -v node))"
cd "$PROJECT_DIR" || exit 1

# --- Dipendenze ---
if [ ! -x "$PROJECT_DIR/node_modules/.bin/tsx" ]; then
    echo "Dipendenze mancanti: eseguo npm install..."
    npm install || { echo "ERRORE: npm install non riuscito."; exit 1; }
fi

# --- Build di produzione ---
# Ricostruisce se il build manca OPPURE se i sorgenti sono più recenti
# dell'ultimo build (es. dopo un aggiornamento da git): senza, il server
# continuava a servire la versione vecchia finché qualcuno non ricordava
# `npm run build` a mano — ed era esattamente il bug "il telefono vede
# ancora il comportamento di ieri".
needs_build=0
if [ ! -f "$PROJECT_DIR/.next/BUILD_ID" ]; then
    needs_build=1
elif find "$PROJECT_DIR/src" "$PROJECT_DIR/https-proxy.ts" "$PROJECT_DIR/package.json" \
        -newer "$PROJECT_DIR/.next/BUILD_ID" -print -quit 2>/dev/null | grep -q .; then
    needs_build=1
fi
if [ "$needs_build" = "1" ]; then
    echo "Build di produzione assente o sorgenti aggiornati: eseguo npm run build..."
    npm run build || { echo "ERRORE: build non riuscita."; exit 1; }
fi

# --- Certificato TLS ---
# Rigenera se manca, se sta per scadere, o se uno degli IP attuali della
# macchina non è nel SAN: con IP cambiato (DHCP) il telefono vedeva un
# certificato "sbagliato" per il nuovo indirizzo e non entrava. La CA resta
# la stessa, quindi i dispositivi che l'hanno installata continuano a fidarsi.
cert_needs_regen() {
    local cert="$PROJECT_DIR/localhost-cert.pem"
    [ -f "$cert" ] && [ -f "$PROJECT_DIR/localhost-key.pem" ] || return 0
    openssl x509 -in "$cert" -noout -checkend $((7 * 86400)) >/dev/null 2>&1 || return 0
    local san ips ip
    san="$(openssl x509 -in "$cert" -noout -ext subjectAltName 2>/dev/null \
        || openssl x509 -in "$cert" -noout -text 2>/dev/null | grep -A1 'Subject Alternative Name' || true)"
    if [ "$(uname -s)" = "Darwin" ]; then
        ips="$(ifconfig 2>/dev/null | awk '/inet /{print $2}' | grep -v '^127\.' || true)"
    else
        ips="$(ip -4 -o addr show scope global 2>/dev/null | awk '{split($4,a,"/"); print a[1]}' || true)"
        [ -z "$ips" ] && ips="$(hostname -I 2>/dev/null || true)"
    fi
    for ip in $ips; do
        case "$san" in
            *"$ip"*) ;;
            *) return 0 ;;
        esac
    done
    return 1
}
if cert_needs_regen; then
    echo "Certificato TLS assente, in scadenza o con IP non aggiornati: lo (ri)genero..."
    "$PROJECT_DIR/scripts/gen-cert.sh" || { echo "ERRORE: generazione certificato fallita."; exit 1; }
fi

# --- Schema database ---
# La migrazione è idempotente (crea ciò che manca, non tocca i dati): la
# facciamo a ogni avvio così chi installa NODO non deve ricordarsi il passo
# `npm run db:migrate` a mano. Se fallisce è quasi sempre DATABASE_URL
# sbagliata in .env — fermarsi qui con un errore chiaro è meglio di un'app
# che si apre ma si rompe a ogni chiamata API.
echo "Verifica schema database..."
npm run db:migrate || {
    echo "ERRORE: migrazione database fallita (vedi sopra). Controlla DATABASE_URL in .env."
    exit 1
}

# L'helper muove mouse e tastiera reali: senza, il controllo remoto si ferma
# dentro la pagina NODO. Lo avviamo insieme al server, se è installato.
start_helper() {
    # Prima si saltava in silenzio: "controllo limitato alla pagina" senza
    # che nessuno capisse perché. Se manca, installalo (una volta sola).
    if [ ! -d "$PROJECT_DIR/helper/node_modules" ]; then
        echo "Helper non installato: installo le sue dipendenze..."
        npm --prefix "$PROJECT_DIR/helper" install || {
            echo "ERRORE installazione helper (vedi log sopra). Il controllo remoto vero non sarà disponibile."
            return 0
        }
    fi
    if [ "$(uname -s)" = "Darwin" ] && [ ! -x "$PROJECT_DIR/helper/nodo-input" ]; then
        bash "$PROJECT_DIR/helper/build-native.sh" || echo "ERRORE compilazione iniettore nativo (vedi sopra)."
    fi
    if curl -s --max-time 1 http://127.0.0.1:8899/health >/dev/null 2>&1; then
        echo "Helper input nativo già attivo su 127.0.0.1:8899."
        return 0
    fi
    nohup node "$PROJECT_DIR/helper/input-agent.mjs" >"$HELPER_LOG" 2>&1 &
    echo "$!" >"$HELPER_PID_FILE"
    for _ in $(seq 1 12); do
        if curl -s --max-time 1 http://127.0.0.1:8899/health >/dev/null 2>&1; then
            echo "Helper input nativo attivo: mouse e tastiera reali disponibili."
            return 0
        fi
        sleep 0.3
    done
    echo "Helper non avviato (vedi $HELPER_LOG)."
    echo "Su macOS serve il permesso Accessibilità al terminale che avvia NODO."
    return 0
}

echo "Avvio del server Next.js con proxy HTTPS..."

# setsid (Linux) crea una nuova sessione; su macOS non esiste, si usa nohup.
if command -v setsid >/dev/null 2>&1; then
    setsid "$PROJECT_DIR/node_modules/.bin/tsx" "$PROJECT_DIR/https-proxy.ts" >"$LOG_FILE" 2>&1 &
else
    nohup "$PROJECT_DIR/node_modules/.bin/tsx" "$PROJECT_DIR/https-proxy.ts" >"$LOG_FILE" 2>&1 &
fi
PARENT_PID=$!
echo "$PARENT_PID" >"$PID_FILE"
# Su macOS setsid non esiste: il figlio eredita il gruppo di processi della
# shell che ha lanciato lo script. Salvare quel PGID significherebbe, allo
# stop, uccidere anche il terminale dell'utente: in quel caso non si salva.
OWN_PGID=$(ps -o pgid= -p $$ 2>/dev/null | tr -d ' ')
PGID=$(ps -o pgid= -p "$PARENT_PID" 2>/dev/null | tr -d ' ')
if [ -n "$PGID" ] && [ "$PGID" != "$OWN_PGID" ]; then
    echo "$PGID" >"$PGID_FILE"
else
    rm -f "$PGID_FILE"
fi

echo "Attesa del server..."
for _ in $(seq 1 30); do
    if curl -s --max-time 1 "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1; then
        echo ""
        echo "Server avviato (PID: $PARENT_PID)"
        echo "  HTTPS: https://localhost:$HTTPS_PORT"
        echo "  HTTP:  http://localhost:$HTTP_PORT (solo redirect a HTTPS)"
        echo ""
        start_helper
        echo ""
        echo "Token di accesso: data/nodo-token"
        echo "Il primo dispositivo collegato via localhost viene accoppiato in automatico;"
        echo "per gli altri usa il pulsante 'Condividi URL' che include il token."
        apri_browser "$NODO_HTTPS_URL"
        exit 0
    fi
    if ! kill -0 "$PARENT_PID" 2>/dev/null; then
        echo ""
        echo "ERRORE: il processo del server è terminato. Log:"
        echo "-------------------------------------"
        cat "$LOG_FILE" 2>/dev/null
        echo "-------------------------------------"
        rm -f "$PID_FILE" "$PGID_FILE"
        exit 1
    fi
    sleep 1
done

echo ""
echo "ERRORE: il server non ha risposto entro 30 secondi. Log:"
echo "-------------------------------------"
cat "$LOG_FILE" 2>/dev/null
echo "-------------------------------------"
exit 1
