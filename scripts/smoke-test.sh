#!/usr/bin/env bash
# Smoke test end-to-end di NODO: avvia il server (se non è già attivo),
# verifica porte/HTTPS/pairing/helper, poi ferma tutto e ripulisce.
#
# Uso: npm run smoke
# Se il server è già avviato, lo usa com'è e NON lo ferma alla fine.
set -uo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR" || exit 1

HTTPS_PORT="${NODO_HTTPS_PORT:-3443}"
HTTP_PORT="${NODO_HTTP_PORT:-3000}"
PASS=0 FAIL=0
STARTED_BY_SMOKE=0
TEST_DEVICE_KEY="nodo-smoke-test-001"

cleanup() {
    if [ -n "${TOKEN:-}" ] && [ "$STARTED_BY_SMOKE" = "1" ]; then
        local id
        id="$(curl -sk --max-time 3 -H "X-Nodo-Token: $TOKEN" "https://127.0.0.1:$HTTPS_PORT/api/devices" 2>/dev/null \
            | python3 -c "import json,sys; d=json.load(sys.stdin); print(next((str(x['id']) for x in d.get('devices',[]) if x['deviceKey']=='$TEST_DEVICE_KEY'),''))" 2>/dev/null || true)"
        [ -n "$id" ] && curl -sk --max-time 3 -X DELETE -H "X-Nodo-Token: $TOKEN" \
            -H 'Content-Type: application/json' -d "{\"id\":$id}" "https://127.0.0.1:$HTTPS_PORT/api/devices" >/dev/null 2>&1 || true
    fi
    if [ "$STARTED_BY_SMOKE" = "1" ]; then
        ./stop-server.sh </dev/null >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

check() { # check <descrizione> <comando...>
    local desc="$1"; shift
    if "$@" >/dev/null 2>&1; then
        echo "  OK  $desc"; PASS=$((PASS + 1))
    else
        echo "  FAIL $desc"; FAIL=$((FAIL + 1))
    fi
}

server_up() { curl -sk --max-time 2 "https://127.0.0.1:$HTTPS_PORT/api/health" 2>/dev/null | grep -q '"ok":true'; }

echo "== NODO smoke test =="

if server_up; then
    echo "Server già attivo: uso quello (non lo fermo)."
else
    echo "Avvio del server..."
    STARTED_BY_SMOKE=1
    ./start-server.sh </dev/null >/tmp/nodo-smoke-start.log 2>&1
    for _ in $(seq 1 30); do server_up && break; sleep 1; done
fi

# IP LAN primario (per la prova "come da telefono")
LAN_IP=""
if [ "$(uname -s)" = "Darwin" ]; then
    LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
fi
[ -z "$LAN_IP" ] && LAN_IP="127.0.0.1"

# NB: i controlli con pipe vanno dentro bash -c: fuori, `check ... | grep`
# girerebbe in subshell e conteggio/stampa andrebbero persi.
check "HTTPS /api/health risponde ok" \
    bash -c "curl -sk --max-time 3 'https://127.0.0.1:$HTTPS_PORT/api/health' | grep -q '\"ok\":true'"
check "HTTPS raggiungibile da IP LAN ($LAN_IP, come da telefono)" \
    bash -c "curl -sk --max-time 3 'https://$LAN_IP:$HTTPS_PORT/api/health' | grep -q '\"ok\":true'"
check "HTTP :$HTTP_PORT redirige a HTTPS" \
    bash -c "curl -s --max-time 3 -o /dev/null -D - 'http://127.0.0.1:$HTTP_PORT/' | grep -qi '^location: https://'"
check "Pagina /ca in HTTP risponde" \
    bash -c "curl -s --max-time 3 'http://127.0.0.1:$HTTP_PORT/ca' | grep -q 'Installa il certificato di NODO'"
check "Download CA (/api/ca) è un certificato valido" \
    bash -c "curl -s --max-time 3 'http://127.0.0.1:$HTTP_PORT/api/ca' | openssl x509 -noout -subject 2>/dev/null | grep -q 'NODO Local CA'"
check "TLS verificato contro la CA locale" \
    curl -s --cacert nodo-ca.pem --max-time 3 -o /dev/null "https://$LAN_IP:$HTTPS_PORT/"
check "Slogan nuovo presente nella pagina servita" \
    bash -c "curl -sk --max-time 3 'https://127.0.0.1:$HTTPS_PORT/' | grep -q 'Collega tutti i tuoi PC'"
check "Helper nativo attivo con token" \
    bash -c "curl -s --max-time 3 'http://127.0.0.1:8899/health' | grep -q '\"hasToken\":true'"
HELPER_VER="$(curl -s --max-time 3 http://127.0.0.1:8899/health 2>/dev/null | grep -o '"version":"[^"]*"' | head -1 | cut -d'"' -f4)"
EXPECTED_VER="$(grep -o 'EXPECTED_HELPER_VERSION = "[^"]*"' src/lib/client/api.ts | cut -d'"' -f2)"
check "Versione helper allineata all'app (helper $HELPER_VER, atteso $EXPECTED_VER)" \
    test "$HELPER_VER" = "$EXPECTED_VER"

check "File token presente su disco dopo l'avvio" \
    test -s data/nodo-token

TOKEN="$(tr -d '\n' < data/nodo-token 2>/dev/null || true)"
if [ -n "$TOKEN" ]; then
    check "Pairing con token (cookie) da rete" \
        bash -c "curl -sk --max-time 3 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{\"token\":\"$TOKEN\"}' 'https://$LAN_IP:$HTTPS_PORT/api/pairing' | grep -q '^200$'"
    check "API senza credenziali rifiutata (401)" \
        bash -c "[ \"\$(curl -sk --max-time 3 -o /dev/null -w '%{http_code}' 'https://$LAN_IP:$HTTPS_PORT/api/devices')\" = '401' ]"
    # Adozione token da file a server acceso: scrivo un token diverso nel
    # file, il pairing deve accettarlo senza riavvio; poi ripristino subito.
    SMOKE_TOKEN="smoke-token-adoption-0000000001"
    cp data/nodo-token /tmp/nodo-smoke-token.bak 2>/dev/null || true
    printf '%s' "$SMOKE_TOKEN" > data/nodo-token
    ADOPT_CODE="$(curl -sk --max-time 3 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"token\":\"$SMOKE_TOKEN\"}" "https://$LAN_IP:$HTTPS_PORT/api/pairing" 2>/dev/null || true)"
    [ -f /tmp/nodo-smoke-token.bak ] && cp /tmp/nodo-smoke-token.bak data/nodo-token
    check "Token cambiato su file a server acceso viene adottato (pairing $ADOPT_CODE)" \
        test "$ADOPT_CODE" = "200"
    check "Heartbeat crea un dispositivo e lo si cancella" \
        bash -c "curl -sk --max-time 3 -H 'X-Nodo-Token: $TOKEN' -H 'Content-Type: application/json' \
            -d '{\"deviceKey\":\"$TEST_DEVICE_KEY\",\"name\":\"Smoke test\",\"platform\":\"Test\"}' \
            'https://$LAN_IP:$HTTPS_PORT/api/devices/heartbeat' | grep -q '\"device\"'"
else
    echo "  SKIP pairing (data/nodo-token assente)"; FAIL=$((FAIL + 1))
fi

echo ""
echo "Esito: $PASS ok, $FAIL falliti."
[ "$FAIL" = "0" ]
