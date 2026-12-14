![NODO](docs/banner.png)

[![Licenza MIT](docs/badges/license.svg)](LICENSE)
![Next.js 16](docs/badges/nextjs.svg)
![Node 20.9+](docs/badges/node.svg)
![PostgreSQL 14+](docs/badges/postgresql.svg)
![WebRTC](docs/badges/webrtc.svg)

**NODO** — Tutti i file in un unico dispositivo: collega tutti i tuoi PC e lavoraci come
fossero uno solo. Trascini un file dal PC e lo trovi sull'altro, vedi lo schermo remoto,
muovi il mouse vero, mandi un link da aprire. Tutto in casa tua, senza cloud e senza account.

![Interfaccia di NODO](docs/screenshot.png)

---

## Indice

- [Caratteristiche](#caratteristiche)
- [Come funziona](#come-funziona)
- [Requisiti](#requisiti)
- [Avvio rapido](#avvio-rapido)
- [Collegare un altro computer](#collegare-un-altro-computer)
- [Porte, redirect e certificato](#porte-redirect-e-certificato)
- [Sicurezza](#sicurezza)
- [Architettura](#architettura)
- [API](#api)
- [Script](#script)
- [Database e migrazioni](#database-e-migrazioni)
- [Controllo remoto nativo (helper)](#controllo-remoto-nativo-helper)
- [Configurazione](#configurazione)
- [Risoluzione problemi](#risoluzione-problemi)
- [Limiti noti](#limiti-noti)
- [Licenza](#licenza)

## Caratteristiche

- **File veri, non finti.** Gli upload finiscono in `data/uploads/` e si scaricano in
  streaming: nessun blob nel database, nessun file caricato per intero in memoria.
- **Schermo remoto via WebRTC, in entrambi i sensi.** Condividi il tuo schermo, oppure
  chiedi di vedere quello di un altro PC da un pulsante sulla sua scheda: lui accetta con
  un click (il browser non permette la cattura senza consenso) e parte la sessione.
  Controllo mouse/tastiera, trascinamento, scorciatoie, tastiera virtuale per i caratteri
  speciali, **Esc per uscire dal controllo** e disconnessione pulita da entrambi i lati.
- **Input di sistema reale.** Un piccolo helper locale (`helper/input-agent.mjs`), da
  avviare su **ogni** PC da controllare, muove il mouse vero: non solo il cursore dentro
  la pagina. Se manca, chi guarda vede lo schermo ma capisce subito perché non controlla.
- **File sul PC remoto.** Trascina un file sul video dello schermo remoto per inviarlo
  (finisce tra i file condivisi del server, scaricabile dall'altro PC); per gestire i file
  già presenti sul PC remoto basta controllarlo e aprire Finder/Esplora Risorse.
- **Aggiornamenti in tempo reale con SSE.** Un solo stream apre dispositivi, file e
  segnali: niente polling ogni secondo.
- **Accesso con token condiviso.** Le API di lettura e scrittura richiedono un token;
  il primo dispositivo si accoppia da solo, gli altri ricevono un link con token.
- **TLS in casa.** Proxy HTTPS con CA locale e certificato firmato, generati al volo:
  installi la CA una volta sui PC e l'avviso del browser sparisce. Serve anche a
  `getDisplayMedia` e a non far viaggiare il token in chiaro.
- **Comandi remoti.** Apri un URL sul PC remoto, invia un messaggio, leggi un appunto,
  fai suonare un avviso.
- **Zero servizi esterni.** Basta un PostgreSQL (Neon, Supabase o locale) e Node.

## Come funziona

```
Browser A (PC1)                 Server NODO (PC1)                 Browser B (PC2)
   │                                   │                                │
   ├── SSE /api/events ───────────────►│◄──────── SSE /api/events ──────┤
   │   (dispositivi + file)            │                                │
   ├── POST /api/signals ─────────────►│  segnali WebRTC (offer/answer) │
   │                                   │◄────── GET /api/signals ───────┤
   ├══ WebRTC media + data channel ════════════════════════════════════►│
   │                                   │                                │
   │                         PostgreSQL (metadati)                     │
   │                         data/uploads (file)                       │
```

Il server è solo un ponte per i segnali: l'immagine dello schermo viaggia diretto tra i
due browser (quando la rete lo permette), quindi non consuma banda del server.

## Requisiti

- **Node.js ≥ 20.9** (Next.js 16)
- **PostgreSQL** ≥ 14 (Neon, Supabase o installazione locale)
- Un browser Chromium/Firefox aggiornato
- Per il controllo nativo: macOS, Windows o Linux con l'helper installato

## Avvio rapido

Sul PC che farà da **server** (basta un PC acceso della rete), tre comandi:

```bash
git clone https://github.com/jeaders/localsharefile.git
cd localsharefile

npm install
cp .env.example .env       # dentro .env metti DATABASE_URL (PostgreSQL: Neon, Supabase o locale)
npm run server             # tutto il resto lo fa lui
```

`npm run server` fa tutto da solo al primo avvio: installa ciò che manca,
costruisce l'app, crea schema e indici del database (`db:migrate` è
idempotente, e viene riverificato a ogni avvio), genera o aggiorna il
certificato TLS, avvia proxy HTTPS e helper, e apre il browser su questo PC
(dove l'accoppiamento è automatico). `npm run db:migrate` resta disponibile
a mano, ma non è un passo obbligatorio dell'installazione.

`npm run server` stampa gli indirizzi della rete:

```
[NODO] Proxy HTTPS sulla porta 3443 (modalità produzione)
[NODO] Porta 3000: nessuna app, solo redirect a HTTPS
[NODO] Apri uno di questi indirizzi dagli altri dispositivi:
  - https://192.168.1.68:3443
```

Per fermare tutto: `npm run server:stop`. Il PC server deve restare acceso
con NODO in esecuzione: se lo spegni o fermi il server, gli altri dispositivi
non vedono più niente.

### Aprire NODO da telefono e dagli altri dispositivi

1. **Stessa rete**: telefono/altri PC sulla stessa Wi-Fi del PC server (non 4G/5G).
   Il server è avviato con `npm run server` oppure `npm run dev` — entrambi HTTPS.
2. **Link con token**: su un dispositivo già accoppiato (il browser del server va da sé)
   premi **Condividi URL** e copia il link, tipo
   `https://192.168.1.68:3443/?token=…`. Aprirlo è ciò che accoppia il nuovo dispositivo:
   l'indirizzo nudo senza `?token=` resta alla schermata di accoppiamento.
3. **Avviso certificato** (prima volta): `Avanzate → Procedi` fa entrare subito.
   Per toglierlo definitivamente installa la CA da `http://192.168.1.68:3000/ca`
   (la pagina ha i passi per Windows, macOS, Firefox, Android e iPhone).
4. **Solo per controllare un altro PC** (mouse/tastiera veri): su quel PC serve
   anche l'helper — nella cartella del progetto clonato `npm run helper:start`,
   oppure lo zip pronto di `npm run client:package`. Da telefono l'helper
   non serve: file, comandi e visione schermo funzionano dal browser.

In sviluppo, con hot reload:

```bash
npm run dev          # hot reload dietro proxy HTTPS: https://localhost:3443 E https://IP:3443 (telefono incluso)
npm run dev:http     # SOLO per sviluppo in locale: Next in HTTP su localhost:3000, niente HTTPS/LAN
```

> `npm run dev` e `npm run server` sono gli unici due modi per servire NODO
> sulla rete: entrambi accendono il proxy HTTPS (3443) e il certificato si
> aggiorna da solo se cambia l'IP della macchina. `dev:http` invece è solo
> per sbirciare l'app sul PC stesso: da telefono non risponde.
> Dietro `npm run server`/`server:stop` ci sono `start-server.sh` e
> `stop-server.sh`: sono loro ad avviare proxy, app, certificato e helper
> (doppio clic su un file `.sh` in Finder lo apre in editor: si lanciano da
> terminale con `npm run server`, oppure direttamente `./start-server.sh`).

> La condivisione dello schermo richiede un **contesto sicuro**: `localhost` oppure HTTPS.
> Da un altro PC apri sempre l'URL `https://…` e accetta l'avviso del certificato la prima volta
> (oppure installa la CA, così l'avviso non compare).
>
> La porta `3000` non serve l'app: risponde con un **redirect 301** a HTTPS, quindi
> `http://192.168.1.68:3000`, `https://192.168.1.68:3000` e `http://192.168.1.68:3443`
> finiscono tutti sull'app. Dettagli in [Porte, redirect e certificato](#porte-redirect-e-certificato).

## Collegare un altro computer

1. Sulla macchina del server, apri NODO: l'accoppiamento è **automatico** (richiesta da loopback).
2. Premi **Condividi URL**: il link copiato contiene il token e l'**IP reale del server**,
   es. `https://192.168.1.68:3443/?token=…` (mai `localhost`, che sugli altri PC non esiste).
3. Incollalo sull'altro PC: viene accoppiato al primo accesso e il token finisce in un cookie.
4. La prima volta il browser avvisa del certificato: installa la CA di NODO **una volta sola**
   (vedi sotto) e l'avviso non compare più.

Il token vive in `data/nodo-token` (permessi `600`) oppure in `NODO_TOKEN`. Per revocare
tutti gli accessi: cancella il file (o cambia `NODO_TOKEN`) e riavvia; i dispositivi vanno
riaccoppiati. Chi ha il link ha accesso completo: trattalo come una password.

## Porte, redirect e certificato

### Le tre porte e chi risponde

| Porta | Variabile | Chi ascolta | Cosa risponde |
|---|---|---|---|
| `3000` | `NODO_HTTP_PORT` | il proxy, su `0.0.0.0` | in chiaro **solo** `/ca` (istruzioni) e `/api/ca` (la CA da scaricare). Tutto il resto: **301** a `https://…:3443`. L'app non viene mai servita qui. |
| `3443` | `NODO_HTTPS_PORT` | il proxy, su `0.0.0.0` | **l'app in HTTPS**; se arriva HTTP in chiaro, redirect a HTTPS. |
| `3100` | `NODO_APP_PORT` | Next.js, solo su `127.0.0.1` | la vera app, raggiungibile solo dalla macchina del server. |

Perché è così: `getDisplayMedia` (condivisione schermo) richiede un contesto sicuro, quindi
l'app deve viaggiare su HTTPS; e Next resta su loopback così il proxy è l'unico ingresso e
`X-Forwarded-For` è affidabile. La porta 3000 esiste solo come porta d'ingresso "di cortesia":
non espone nessuna API, risponde con un redirect e basta.

Cosa succede con l'indirizzo sbagliato:

| Digiti | Prima | Adesso |
|---|---|---|
| `http://IP:3000` | connessione rifiutata dagli altri PC (Next era solo su loopback) | `/ca` e `/api/ca` in chiaro, il resto **301** → `https://IP:3443` |
| `https://IP:3000` | `ERR_SSL_PROTOCOL_ERROR` (porta solo HTTP) | **301** → `https://IP:3443` |
| `http://IP:3443` | connessione chiusa, pagina bianca | **301** → `https://IP:3443` |
| `https://IP:3443` | app, con avviso del certificato | app, con avviso finché non installi la CA |

### Rendere affidabile il certificato (niente più avviso)

`npm run cert` crea una **CA locale** (`nodo-ca.pem`) e firma con quella il certificato del
server. Basta installare la CA una volta su ogni PC: dopo, Chrome, Edge e Safari aprono NODO
senza avvisi e la condivisione schermo parte subito.

1. Apri **`http://192.168.1.68:3000/ca`**: pagina di istruzioni e pulsante di download
   (`/api/ca` restituisce direttamente il file `nodo-ca.crt`). È HTTP semplice di proposito,
   così funziona anche quando il browser non si fida ancora del certificato. In alternativa
   copia `nodo-ca.pem` a mano.
2. **Windows** — PowerShell **come amministratore**:
   ```powershell
   .\scripts\trust-cert.ps1
   ```
   Oppure doppio clic sul `.crt` → *Installa certificato* → *Computer locale* →
   *Autorità di certificazione radice attendibili*.
3. **macOS**: `npm run cert:trust` (chiede la password e aggiunge la CA al portachiavi di sistema).
4. **Firefox** usa un archivio suo: *Impostazioni → Privacy e sicurezza → Certificati →
   Autorità → Importa* e scegli `nodo-ca.pem`.
5. Chiudi e riapri il browser.

La CA vale 10 anni e **non cambia** quando rigeneri il certificato del server (dopo un cambio
di IP o alla scadenza): i PC che l'hanno installata continuano a fidarsi. Per rimuoverla,
cancella "NODO Local CA" dal portachiavi (macOS) o dall'archivio certificati (Windows).
Se elimini `nodo-ca.pem` e `nodo-ca-key.pem`, `npm run cert` ne crea una nuova e va
reinstallata sui PC.

## Sicurezza

Cosa fa NODO:

| Protezione | Dove |
|---|---|
| Token obbligatorio su tutte le API dati | `src/lib/auth.ts`, `requireAuth()` |
| Confronto in tempo costante del token | `timingSafeEqual` |
| Cookie `SameSite=Lax` (+ `Secure` dietro HTTPS) | `/api/pairing` |
| Accoppiamento automatico **solo** da loopback | `isLoopbackRequest()` |
| `X-Forwarded-For` fidato solo perché Next ascolta su `127.0.0.1` | `https-proxy.ts` |
| Porta 3000 senza applicazione: solo redirect, nessuna API in chiaro | `https-proxy.ts` |
| Helper: allowlist di origini locali + token | `helper/input-agent.mjs` |
| Validazione di URL/comandi remoti (niente `javascript:`) | `/api/signals` |
| Header `nosniff`, `DENY`, `no-referrer`, `Permissions-Policy` | `next.config.ts` |
| Segreti fuori dal repo (`.env`, `*.pem`, `data/`) | `.gitignore` |

Cosa **non** fa:

- non è pensato per essere esposto a Internet: il modello di fiducia è "rete locale fidata";
- il certificato è firmato da una CA locale creata da NODO: finché non la installi su un PC,
  il suo browser mostra un avviso;
- chi ottiene il token ha accesso completo: trattalo come una password della rete;
- l'helper bypassa le protezioni del browser: installalo solo su macchine tue.

## Architettura

```
src/
├─ app/
│  ├─ page.tsx              # composizione UI (hook + componenti)
│  ├─ layout.tsx, error.tsx, globals.css
│  └─ api/
│     ├─ pairing/           # accoppiamento e cookie
│     ├─ events/            # SSE dispositivi + file
│     ├─ signals/           # segnali WebRTC (+ stream SSE)
│     ├─ files/, files/[id] # upload, elenco, download streaming, delete
│     ├─ devices/           # elenco, rinomina, rimozione, heartbeat
│     ├─ server-info/       # URL e porte reali
│     └─ health/            # stato servizio + DB
├─ components/              # Sidebar, Topbar, FilesTable, RemoteScreenCard, …
├─ hooks/                   # useScreenShare, useSignals, useSharedState, usePairing, …
├─ lib/
│  ├─ auth.ts               # token, cookie, loopback
│  ├─ bus.ts, sse.ts        # event bus in-process + stream
│  ├─ queries.ts            # accesso dati, percorsi su disco
│  ├─ maintenance.ts        # pulizia segnali/dispositivi, tick di stato
│  └─ client/               # api, storage, formattazione, tipi condivisi
├─ db/                      # schema Drizzle + connessione
instrumentation.ts          # avvio dei job di manutenzione
migrate.ts                  # migrazione idempotente + backfill blob → disco
https-proxy.ts              # proxy HTTPS, XFF, upgrade WebSocket
scripts/gen-cert.sh         # certificato TLS con gli IP correnti
helper/                     # agente di input nativo (Node, nut.js)
drizzle/                    # migrazioni SQL generate
```

**Storage.** Il database conserva solo i metadati (`files.storage_path`, dimensione, mime,
mittente). Il contenuto sta su disco; il download usa `createReadStream` →
`Readable.toWeb`, quindi anche un file da 2 GB non occupa RAM. L'eliminazione cancella
record **e** file.

**Realtime.** `src/lib/bus.ts` espone un event bus su `globalThis` (sopravvive all'hot
reload). `/api/events` invia uno snapshot con debounce di 400 ms a ogni cambiamento;
`/api/signals/stream` consegna i segnali WebRTC appena arrivano, con replay degli ultimi
2 minuti per chi si ricollega.

**Manutenzione.** Ogni 15 secondi aggiorna lo stato online/offline; elimina i segnali più
vecchi di 15 minuti e i dispositivi inattivi da 30 giorni.

## API

Tutte le rotte `token` richiedono `X-Nodo-Token`, `Authorization: Bearer …` oppure il
cookie `nodo_token`; senza credenziali rispondono **401**.

| Metodo | Percorso | Auth | Descrizione |
|---|---|---|---|
| `GET` | `/api/health` | — | stato del servizio e del database |
| `GET` | `/api/pairing` | — | stato accoppiamento; il token locale solo da loopback |
| `POST` | `/api/pairing` | body `{token}` | verifica il token e imposta il cookie |
| `DELETE` | `/api/pairing` | — | cancella il cookie di questo browser |
| `GET` | `/api/server-info` | — | host, porte e URL HTTPS da condividere |
| `GET` | `/api/devices` | token | elenco dispositivi con presenza |
| `PATCH` | `/api/devices` | token | rinomina un dispositivo |
| `DELETE` | `/api/devices` | token | rimuove un dispositivo dal registro |
| `POST` | `/api/devices/heartbeat` | token | aggiorna la presenza |
| `GET` | `/api/events` | token | SSE: snapshot di dispositivi e file |
| `GET` | `/api/files` | token | elenco file |
| `POST` | `/api/files` | token | upload multipart (scrittura su disco) |
| `DELETE` | `/api/files?id=N` | token | elimina record e file su disco |
| `GET` | `/api/files/:id` | token | download in streaming |
| `POST` | `/api/signals` | token | invia segnale (offer, answer, ICE, chat, comandi) |
| `GET` | `/api/signals?to=…` | token | segnali pendenti per un dispositivo |
| `DELETE` | `/api/signals` | token | svuota i segnali |
| `GET` | `/api/signals/stream` | token | SSE dei segnali in arrivo |

Esempio:

```bash
TOKEN=$(cat data/nodo-token)
curl -H "X-Nodo-Token: $TOKEN" https://localhost:3443/api/devices
curl -H "X-Nodo-Token: $TOKEN" -o scaricato.zip https://localhost:3443/api/files/3
```

## Script

| Comando | Cosa fa |
|---|---|
| `npm run server` | avvio completo: dipendenze, build, certificato, HTTPS, browser |
| `npm run server:stop` | arresta il server avviato da `npm run server` |
| `npm run dev` | dev server con hot reload dietro proxy HTTPS (3443, LAN inclusa) |
| `npm run dev:https` | alias di `npm run dev` |
| `npm run dev:http` | solo sviluppo locale: Next in HTTP su `localhost:3000` (niente HTTPS, niente telefono) |
| `npm run build` / `npm start` | build e avvio di produzione (Next solo su loopback) |
| `npm run db:migrate` | schema, indici, backfill blob → disco (idempotente) |
| `npm run db:generate` | nuova migrazione SQL in `drizzle/` dallo schema |
| `npm run cert` | crea la CA locale (se manca) e rigenera il certificato TLS con gli IP correnti |
| `npm run cert:trust` | installa la CA nel portachiavi di macOS (una volta sola) |
| `npm run helper` / `helper:install` | helper di input nativo (avvio manuale / installazione) |
| `npm run helper:start` | helper standalone per i PC controllati che non sono il server (token guidato) |
| `npm run client:package` | genera `dist/nodo-client.zip`: helper+token+CA+launcher pronti per un PC client |
| `npm run smoke` | test end-to-end: avvia il server, verifica porte/HTTPS/pairing/helper, ferma tutto |
| `npm run lint` / `typecheck` | ESLint e TypeScript |

Avvio e arresto dal terminale, nella cartella del progetto: `npm run server` /
`./start-server.sh` e `npm run server:stop` / `./stop-server.sh` (sono gli unici
due script di avvio: gli `npm run server` li chiamano direttamente).
Per un PC controllato da consegnare a qualcuno che non usa il terminale,
`npm run client:package` genera `dist/nodo-client.zip` con helper, token, CA
e launcher a doppio clic già pronti (vedi sotto).

## Database e migrazioni

- Schema in `src/db/schema.ts` (Drizzle ORM), tabelle `devices`, `files`, `signals`.
- Indici su `signals(target_id)`, `signals(created_at)`, `devices(last_seen_at)`,
  `files(created_at)`.
- `npm run db:migrate` è **idempotente**: crea ciò che manca, sposta i vecchi blob
  (`files.content`) su `data/uploads/` e solo alla fine elimina la colonna. Se una copia
  fallisce, la colonna resta.
- `npm run db:generate` produce il SQL in `drizzle/` per le modifiche future allo schema.

`DATABASE_URL` è l'unica variabile obbligatoria. Con provider che usano certificati non
verificabili puoi mettere `DATABASE_SSL_REJECT_UNAUTHORIZED=false`; il default è `true`.

## Controllo remoto nativo (helper)

Il browser non può muovere il mouse di sistema: serve un piccolo processo locale, che
`npm run server` avvia **da solo** insieme al proxy (e `npm run server:stop` ferma).

**Ma l'helper va avviato su OGNI PC da controllare.** Il server sta su una macchina sola:
sugli altri PC apri solo il browser, quindi lì l'helper non parte da solo e chi guarda
quello schermo non muove nessun mouse vero. Su quei PC avvialo con
`npm run helper:start` (o, su Windows, `.\scripts\helper-start.ps1`).
Meglio ancora: dal PC server genera il pacchetto pronto all'uso con
`npm run client:package` → `dist/nodo-client.zip` contiene helper, token già
inserito, CA e launcher `Avvia-Helper` a doppio clic (Mac e Windows), più il
file `nodo.url` con il link di accesso. Lo zip contiene il token: trattalo
come una password e consegnalo solo a chi deve usarlo.

```bash
npm run helper:install  # dipendenze + compilazione dell'iniettore nativo
npm run helper:start    # helper standalone ovunque (chiede il token se manca)
npm run helper          # solo se lo vuoi avviare a mano, su http://127.0.0.1:8899
```

Il launcher chiede il token una volta sola (quello dopo `?token=` nel link condiviso),
lo salva in `data/nodo-token` (permessi `600`) e riavvia tutto da sé al giro dopo.
L'helper rilegge il token periodicamente: se lo incolli mentre è già avviato,
funziona senza riavvio. Per fermarlo: `kill "$(cat .helper.pid)"`.

Su **macOS** l'iniezione usa un binario CoreGraphics scritto per NODO
(`helper/native/nodo-input.swift`, compilato da `helper/build-native.sh`): nut.js non è
utilizzabile su tutte le macchine, perché il suo binario precompilato può essere rifiutato
dalla policy di sistema. Su Windows/Linux resta nut.js.

**Permesso obbligatorio su macOS.** Senza *Impostazioni di Sistema → Privacy e sicurezza →
Accessibilità* al terminale che avvia NODO, l'helper gira ma macOS scarta i click e i tasti.
L'app lo dice in chiaro nella scheda «Schermo Reale»; per verificare da terminale:

```bash
TOKEN=$(cat data/nodo-token)
curl -s -H "X-Nodo-Token: $TOKEN" http://127.0.0.1:8899/selftest
# {"ok":true,...,"trusted":true,...}  ← permesso ok
# {"ok":false,"trusted":false,...}    ← manca il permesso
```

**Controllo totale.** Le coordinate sono normalizzate sullo schermo: condividi
**l'intero schermo**, non una singola finestra, altrimenti i click finiscono fuori posto
(l'app te lo segnala). Con l'helper attivo puoi aprire cartelle, cambiare finestre, usare
scorciatoie (Ctrl/Cmd, Alt, Shift), trascinare, doppio clic e rotella.

Sicurezza dell'helper: accetta solo origini `localhost`/`127.0.0.1`/`10.x`/`192.168.x`/
`172.16-31.x` e richiede `X-Nodo-Token`; tutto il resto è 403/401.

## Configurazione

| Variabile | Default | Descrizione |
|---|---|---|
| `DATABASE_URL` | — | **obbligatoria**, connessione PostgreSQL |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | `true` | verifica del certificato del DB |
| `NODO_TOKEN` | generato | token condiviso (≥ 16 caratteri) |
| `NODO_APP_PORT` | `3100` | porta interna di Next (solo loopback, non va esposta) |
| `NODO_HTTP_PORT` | `3000` | porta HTTP pubblica: risponde solo con un redirect a HTTPS |
| `NODO_HTTPS_PORT` | `3443` | porta HTTPS pubblica: è questa da aprire sugli altri PC |
| `NODO_ALLOWED_ORIGINS` | — | origini extra ammesse in sviluppo, separate da virgola |
| `NODO_MAX_UPLOAD_MB` | `2048` | dimensione massima di un upload |

## Risoluzione problemi

**Il browser dice che la connessione non è privata.**
La CA di NODO non è ancora installata su quel PC: vedi
[Porte, redirect e certificato](#porte-redirect-e-certificato). Nel frattempo puoi accettare
l'avviso (`Avanzate → Procedi`). Se hai cambiato rete o IP, rigenera con `npm run cert` e
riavvia: la CA resta la stessa e non va reinstallata.

**Da telefono non si apre, o resta alla schermata di accoppiamento.**
Quattro controlli, in ordine: (1) il telefono deve essere sulla **stessa Wi-Fi** del PC
server, non in 4G/5G; (2) il server deve essere avviato con `npm run server` oppure
`npm run dev` (entrambi HTTPS sulla 3443) — il vecchio `npm run dev:http` in HTTP
locale non risponde dal telefono; (3) l'indirizzo
completo è `https://IP:3443`, e alla prima visita il browser mostra l'avviso sul
certificato: `Avanzate → Procedi` fa entrare subito, oppure installa la CA (la pagina
`http://IP:3000/ca` ha le istruzioni anche per Android e iPhone); (4) serve il **link
con token** dal pulsante *Condividi URL*: aprendo l'indirizzo nudo, il telefono resta
alla schermata di accoppiamento perché non ha il token. Se hai cambiato rete o IP,
il certificato si rigenera da solo al prossimo avvio del server.

**`https://IP:3443` non risponde, ma l'app in locale funziona.**
Stai usando `npm run dev:http` (Next in HTTP solo per il PC stesso): la 3443 non
esiste e dal telefono quella porta è vuota. Fermalo (`Ctrl+C`) e avvia
`npm run server` (produzione) oppure `npm run dev` (hot reload, stesso HTTPS).
Se è la 3000 a essere occupata da un altro processo, il server parte lo stesso e avvisa
«salto il redirect su 3000»: l'app resta su `https://IP:3443`. Se invece è la 3443 a essere
occupata, il server si ferma e lo dice, perché senza quella porta non c'è nessun NODO.

**`ERR_SSL_PROTOCOL_ERROR` su `localhost:3000`.**
Stavi aprendo in HTTPS la vecchia porta HTTP. Ora la 3000 risponde con un redirect a
`https://localhost:3443`. Se l'errore resta, il server in esecuzione è una versione
precedente: `npm run server:stop`, poi riavvia.

**La condivisione schermo non parte.**
Serve HTTPS (o `localhost`) e il permesso di *Registrazione schermo* su macOS. Su Firefox
`getDisplayMedia` richiede una versione recente.

**Il mouse remoto non si muove, ma lo schermo si vede.**
Nella maggior parte dei casi l'helper non è avviato **sul PC che sta condividendo**
(il server lo avvia solo sulla sua macchina): avvia lì `npm run helper:start`. Chi guarda se ne accorge dal banner sul video.
Verifica sullo stesso PC: `curl http://127.0.0.1:8899/health` (`hasToken` deve essere `true`)
e poi `curl -s -H "X-Nodo-Token: $(cat data/nodo-token)" http://127.0.0.1:8899/selftest`.

**Tutto risponde 401.**
Token assente o cambiato: apri il link con `?token=…`, oppure cancella il cookie e
riaccoppia. Controlla `cat data/nodo-token`.

**La porta 3443 è occupata.**
`NODO_HTTPS_PORT=8443 npm run server`.

**Upload rifiutato per dimensione.**
Alza `NODO_MAX_UPLOAD_MB` (e riavvia).

**Gli aggiornamenti non arrivano / la pagina resta ferma.**
Se metti NODO dietro un altro proxy, disabilita il buffering sulle risposte
`text/event-stream`.

## Limiti noti

- Pensato per la **LAN**: non c'è un server TURN, quindi fuori dalla rete (NAT simmetrico)
  il video può non connettersi.
- Certificato firmato dalla CA locale di NODO: finché non la installi su un PC,
  il suo browser mostra un avviso (una volta sola per PC, vedi sopra).
- **Niente accesso unattended** stile TeamViewer con password: il browser impone che
  a ogni sessione qualcuno sul PC condiviso scelga schermo e confermi. La richiesta
  remota ("Guarda schermo") riduce tutto a un click Accetta, ma non si può aggirare.
- Una scheda vede uno schermo remoto alla volta: se un secondo PC condivide, la vista
  passa a quello (la sessione precedente resta attiva e si può riprendere).
- Due schede sullo stesso computer condividono lo stesso `deviceKey` (stesso dispositivo).
- L'upload passa dal multipart di Next: il file viene bufferizzato dal framework prima di
  essere scritto su disco.
- I file stanno su un solo nodo: `data/uploads/` non è replicato.

## Licenza

Distribuito con licenza **MIT** — vedi [LICENSE](LICENSE).

Copyright © 2026 [Alex Mirici Web Developer](https://alexmirici.netlify.app).

---

<p align="center">
  Realizzato da <a href="https://alexmirici.netlify.app"><strong>Alex Mirici</strong> · Web Developer</a>
</p>
