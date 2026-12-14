#!/usr/bin/env bash
# Genera dist/nodo-client.zip: pacchetto "PC client in un click".
#
# Destinatario: un computer che deve essere controllato da remoto ma NON
# ospita il server. Dentro lo zip trova già tutto, senza dover clonare la
# repo o capire token/cartelle:
#   - helper di input (sorgenti + binario nativo macOS se già compilato)
#   - scripts/helper-start.sh / .ps1 (installano dipendenze e avviano)
#   - data/nodo-token  (il token di QUESTO server, già inserito)
#   - nodo-ca.crt      (la CA locale da installare una volta)
#   - Avvia-Helper.command (macOS) / Avvia-Helper.bat (Windows): doppio clic
#   - nodo.url         (link HTTPS con token, doppio clic e sei dentro)
#   - LEGGIMI.txt      (passi in linguaggio semplice)
#
# ATTENZIONE: lo zip contiene il token = chiave d'accesso alla rete NODO.
# Consegnalo solo a chi deve controllare/essere controllato, come una password.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"

HTTPS_PORT="${NODO_HTTPS_PORT:-3443}"
HTTP_PORT="${NODO_HTTP_PORT:-3000}"

# --- Prerequisiti dal server ---
[ -s "$PROJECT_DIR/data/nodo-token" ] || {
    echo "ERRORE: data/nodo-token assente. Avvia prima il server una volta (npm run server): crea il token."
    exit 1
}
[ -f "$PROJECT_DIR/nodo-ca.pem" ] || {
    echo "ERRORE: nodo-ca.pem assente. Genera i certificati con: npm run cert"
    exit 1
}
TOKEN="$(tr -d ' \t\r\n' < "$PROJECT_DIR/data/nodo-token")"
[ -n "$TOKEN" ] || { echo "ERRORE: data/nodo-token vuoto."; exit 1; }

# IP del server da mettere nel link: raccogli tutti gli IPv4 non-loopback e
# preferisci la LAN domestica (192.168.x, poi 10.x, poi 172.16-31.x): su una
# macchina con VPN/VM la prima interfaccia trovata non sempre è quella giusta.
ALL_IPS=""
if [ "$(uname -s)" = "Darwin" ]; then
    ALL_IPS="$(ifconfig 2>/dev/null | awk '/inet /{print $2}' | grep -v '^127\.' || true)"
else
    ALL_IPS="$(ip -4 -o addr show scope global 2>/dev/null | awk '{split($4,a,"/"); print a[1]}' || true)"
    [ -z "$ALL_IPS" ] && ALL_IPS="$(hostname -I 2>/dev/null || true)"
fi
LAN_IP=""
for prefix in "192.168." "10." "172."; do
    LAN_IP="$(printf '%s\n' $ALL_IPS | grep "^${prefix}" | head -1 || true)"
    [ -n "$LAN_IP" ] && break
done
[ -n "$LAN_IP" ] || LAN_IP="$(printf '%s\n' $ALL_IPS | head -1 || true)"
[ -n "$LAN_IP" ] || { echo "ERRORE: nessun IP di rete trovato su questa macchina."; exit 1; }

# Se l'IP è cambiato dall'ultima generazione del certificato, il link punta
# giusto ma il certificato va rigenerato: avvisiamo, il prossimo avvio del
# server lo fa da solo (la CA resta la stessa).
SAN="$(openssl x509 -in "$PROJECT_DIR/localhost-cert.pem" -noout -ext subjectAltName 2>/dev/null \
    || openssl x509 -in "$PROJECT_DIR/localhost-cert.pem" -noout -text 2>/dev/null | grep -A1 'Subject Alternative Name' || true)"
case "$SAN" in
    *"$LAN_IP"*) ;;
    *) echo "AVVISO: ${LAN_IP} non è nel certificato attuale. Riavvia il server (npm run server):"
       echo "        rigenera il certificato per il nuovo IP, poi rigenera il pacchetto." ;;
esac

APP_URL="https://${LAN_IP}:${HTTPS_PORT}/?token=${TOKEN}"
CA_PAGE="http://${LAN_IP}:${HTTP_PORT}/ca"

# --- Assembla il pacchetto ---
STAGE="$PROJECT_DIR/dist/nodo-client"
rm -rf "$STAGE"
mkdir -p "$STAGE/helper/native" "$STAGE/scripts" "$STAGE/data"

cp "$PROJECT_DIR/helper/input-agent.mjs" "$STAGE/helper/"
cp "$PROJECT_DIR/helper/package.json" "$STAGE/helper/"
cp "$PROJECT_DIR/helper/native/nodo-input.swift" "$STAGE/helper/native/"
cp "$PROJECT_DIR/helper/build-native.sh" "$STAGE/helper/"
chmod +x "$STAGE/helper/build-native.sh"
# Binario nativo già compilato (macOS): se presente, il PC client non ha
# bisogno di swiftc. helper-start.sh lo ricompila se manca/non è suo.
if [ -x "$PROJECT_DIR/helper/nodo-input" ]; then
    cp "$PROJECT_DIR/helper/nodo-input" "$STAGE/helper/nodo-input"
    chmod +x "$STAGE/helper/nodo-input"
fi

cp "$PROJECT_DIR/scripts/helper-start.sh" "$STAGE/scripts/"
cp "$PROJECT_DIR/scripts/helper-start.ps1" "$STAGE/scripts/"
chmod +x "$STAGE/scripts/helper-start.sh"

(umask 077; printf '%s' "$TOKEN" > "$STAGE/data/nodo-token")
cp "$PROJECT_DIR/nodo-ca.pem" "$STAGE/nodo-ca.crt"

cat > "$STAGE/Avvia-Helper.command" <<'EOF'
#!/usr/bin/env bash
# Doppio clic (macOS): avvia l'helper di controllo remoto di NODO.
cd "$(dirname "$0")" || exit 1
exec bash ./scripts/helper-start.sh
EOF
chmod +x "$STAGE/Avvia-Helper.command"

printf '%s\r\n' '@echo off' \
    'rem Doppio clic (Windows): avvia helper di controllo remoto NODO.' \
    'cd /d "%~dp0"' \
    'powershell -ExecutionPolicy Bypass -File "scripts\helper-start.ps1"' \
    'pause' > "$STAGE/Avvia-Helper.bat"

printf '[InternetShortcut]\r\nURL=%s\r\n' "$APP_URL" > "$STAGE/nodo.url"

cat > "$STAGE/LEGGIMI.txt" <<EOF
NODO sul tuo computer — 4 passi, una volta sola
================================================

Questo pacchetto serve a FARSI CONTROLLARE da remoto (mouse e tastiera veri)
tramite NODO, il programma di condivisione attivo sul computer principale
della tua rete (${LAN_IP}).

1) Installa Node.js (se non ce l'hai già): https://nodejs.org
   Ti serve solo per far girare l'helper qui dentro.

2) Installa il certificato una volta sola:
   apri ${CA_PAGE} dal browser e segui le istruzioni del tuo sistema
   (in alternativa: doppio clic su nodo-ca.crt qui dentro).

3) Doppio clic su Avvia-Helper.command (Mac) oppure Avvia-Helper.bat (Windows).
   - Su macOS il sistema chiederà il permesso di Accessibilità:
     abilita il Terminale nelle Impostazioni, poi rilancia.
   - Se tutto va bene compare "Helper attivo".

4) Doppio clic su nodo.url: si apre NODO nel browser, già collegato.
   Per fermare l'helper: chiudi la sua finestra/il suo processo
   (Mac: kill "\$(cat .helper.pid)" da Terminale in questa cartella).

Sicurezza: questo pacchetto contiene il token di accesso alla rete NODO.
Trattalo come una password: non giro su email/WhatsApp verso estranei.
Per aggiornare l'helper: ricopia tutto il pacchetto nuovo (sovrascrivi).
EOF

# --- Zip ---
mkdir -p "$PROJECT_DIR/dist"
ZIP_FILE="$PROJECT_DIR/dist/nodo-client.zip"
rm -f "$ZIP_FILE"
if command -v zip >/dev/null 2>&1; then
    (cd "$PROJECT_DIR/dist" && zip -qr "nodo-client.zip" "nodo-client")
else
    python3 - "$STAGE" "$ZIP_FILE" <<'PYEOF'
import sys, zipfile, pathlib
stage, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(stage.rglob("*")):
        if f.is_file():
            z.write(f, f.relative_to(stage.parent))
PYEOF
fi
rm -rf "$STAGE"

echo "Pacchetto creato: $ZIP_FILE"
echo "  Server: $LAN_IP (HTTPS :$HTTPS_PORT, pagina CA :$HTTP_PORT)"
echo "  Contiene: helper, token, CA, Avvia-Helper (Mac/Windows), nodo.url, LEGGIMI.txt"
echo "ATTENZIONE: lo zip contiene il token di accesso. Consegnalo solo a chi deve usarlo."
