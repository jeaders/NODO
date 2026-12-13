# Avvia SOLO l'helper di input nativo su Windows, senza server NODO.
# Serve su ogni PC controllato da remoto che non ospita il server:
# senza helper, chi guarda quel PC muove solo il cursore nella pagina.
#
# Token: $env:NODO_TOKEN, oppure data\nodo-token, oppure helper\token.txt,
# altrimenti viene chiesto e salvato in data\nodo-token.
$ErrorActionPreference = "Continue"
$ProjectDir = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectDir

function Pause-Exit {
    Write-Host ""
    Write-Host "Premi Invio per chiudere (l'helper resta attivo)..."
    [void](Read-Host)
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "ERRORE: Node.js non trovato. Installa Node >= 20 da https://nodejs.org"
    Pause-Exit; exit 1
}

if (-not (Test-Path "$ProjectDir\helper\node_modules")) {
    Write-Host "Installazione dipendenze helper..."
    npm --prefix "$ProjectDir\helper" install
    if ($LASTEXITCODE -ne 0) { Write-Host "ERRORE: npm install helper fallito."; Pause-Exit; exit 1 }
}

# --- Token ---
$Token = $env:NODO_TOKEN
if (-not $Token -and (Test-Path "$ProjectDir\data\nodo-token")) {
    $Token = (Get-Content "$ProjectDir\data\nodo-token" -Raw).Trim()
}
if (-not $Token -and (Test-Path "$ProjectDir\helper\token.txt")) {
    $Token = (Get-Content "$ProjectDir\helper\token.txt" -Raw).Trim()
}
if (-not $Token) {
    Write-Host "Nessun token trovato. Incolla il token NODO (nel link condiviso: ?token=...):"
    $Token = (Read-Host).Trim()
}
if (-not $Token) {
    Write-Host "ERRORE: token mancante. Copia il link da NODO sul PC server (Condividi URL)."
    Pause-Exit; exit 1
}
$env:NODO_TOKEN = $Token
New-Item -ItemType Directory -Force -Path "$ProjectDir\data" | Out-Null
Set-Content -Path "$ProjectDir\data\nodo-token" -Value $Token -NoNewline

# --- Già attivo? ---
try {
    $null = Invoke-RestMethod -Uri "http://127.0.0.1:8899/health" -TimeoutSec 1
    Write-Host "Helper già attivo su 127.0.0.1:8899."
    Invoke-RestMethod -Uri "http://127.0.0.1:8899/selftest" -Headers @{ "X-Nodo-Token" = $Token } -TimeoutSec 3 | ConvertTo-Json -Compress
    Pause-Exit; exit 0
} catch { }

Write-Host "Avvio helper su http://127.0.0.1:8899 ..."
$proc = Start-Process -FilePath "node" `
    -ArgumentList "`"$ProjectDir\helper\input-agent.mjs`"" `
    -WorkingDirectory $ProjectDir `
    -RedirectStandardOutput "$ProjectDir\.helper.log" `
    -RedirectStandardError "$ProjectDir\.helper.err.log" `
    -WindowStyle Hidden -PassThru
$proc.Id | Set-Content -Path "$ProjectDir\.helper.pid" -NoNewline

for ($i = 0; $i -lt 20; $i++) {
    try {
        $null = Invoke-RestMethod -Uri "http://127.0.0.1:8899/health" -TimeoutSec 1
        Write-Host "Helper attivo. Self-test:"
        Invoke-RestMethod -Uri "http://127.0.0.1:8899/selftest" -Headers @{ "X-Nodo-Token" = $Token } -TimeoutSec 3 | ConvertTo-Json -Compress
        Write-Host ""
        Write-Host "Ora chi guarda questo schermo da NODO può muovere mouse e tastiera veri."
        Write-Host "Per fermarlo: Stop-Process -Id (Get-Content .helper.pid)"
        Pause-Exit; exit 0
    } catch {
        Start-Sleep -Milliseconds 500
    }
}

Write-Host "ERRORE: l'helper non ha risposto. Log:"
Get-Content "$ProjectDir\.helper.log" -ErrorAction SilentlyContinue
Get-Content "$ProjectDir\.helper.err.log" -ErrorAction SilentlyContinue
Pause-Exit; exit 1
