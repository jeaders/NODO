"use client";

import { Maximize2, MousePointer2, ScreenShare, UploadCloud, Video, VideoOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ApiDevice } from "@/lib/client/types";
import type { ScreenShareState } from "@/hooks/useScreenShare";
import { deviceCanShareScreen } from "@/lib/client/format";
import { EXPECTED_HELPER_VERSION } from "@/lib/client/api";
import { VirtualKeyboard } from "@/components/VirtualKeyboard";

type Props = {
  screen: ScreenShareState;
  selectedDevice: ApiDevice | null;
  thisDeviceKey: string;
  /** Trascina file sul video remoto per enviarli (upload verso il server NODO). */
  onDropFiles?: (files: FileList | null) => void;
};

export function RemoteScreenCard({ screen, selectedDevice, thisDeviceKey, onDropFiles }: Props) {
  const canCommand = Boolean(selectedDevice) && selectedDevice?.deviceKey !== thisDeviceKey;
  const otherDevice =
    selectedDevice && selectedDevice.deviceKey !== thisDeviceKey ? selectedDevice : null;
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const [dragOverRemote, setDragOverRemote] = useState(false);
  // Dispositivo solo touch (telefono/tablet senza mouse): lì l'helper nativo
  // non esiste e non serve — serve solo sul PC che condivide lo schermo.
  // Mostrare "helper non attivo su questo PC" su un telefono faceva credere
  // che il controllo fosse rotto mentre guardava normalmente.
  const [isTouchOnly, setIsTouchOnly] = useState(false);
  useEffect(() => {
    const coarse = window.matchMedia("(pointer: coarse)");
    const fine = window.matchMedia("(pointer: fine)");
    const update = () => setIsTouchOnly(coarse.matches && !fine.matches);
    update();
    coarse.addEventListener?.("change", update);
    fine.addEventListener?.("change", update);
    return () => {
      coarse.removeEventListener?.("change", update);
      fine.removeEventListener?.("change", update);
    };
  }, []);

  // Gli elementi <video> vivono qui; lo hook WebRTC li usa per lo stream.
  useEffect(() => {
    screen.registerVideos(localVideoRef.current, remoteVideoRef.current);
  }, [screen, screen.isScreenSharing, screen.isViewingRemote]);

  const requestPending = Boolean(
    otherDevice && screen.pendingRequestKey === otherDevice.deviceKey,
  );
  const alreadyViewingOther =
    Boolean(otherDevice) && screen.activeRemoteKey === otherDevice?.deviceKey;

  return (
    <div className="card remote-card">
      <div className="card-header">
        <div>
          <div className="card-title-line">
            <h3>Schermo Reale (WebRTC)</h3>
            {screen.isScreenSharing && (
              <span className="live-pill">
                <i /> TRASMETTENDO
              </span>
            )}
            {screen.isViewingRemote && (
              <span className="live-pill">
                <i /> RICEVENDO
              </span>
            )}
          </div>
          <p>
            Cattura dello schermo del browser tramite <code>getDisplayMedia</code>. Chi guarda
            può chiedere lo schermo con un click: l&apos;altro PC deve accettare.
          </p>
        </div>
      </div>

      {screen.screenError && (
        <div className="error-note">
          <span>{screen.screenError}</span>
        </div>
      )}

      {screen.incomingRequest && (
        <div className="helper-status-row" role="alert">
          <ScreenShare size={14} />
          <span>
            <strong>{screen.incomingRequest.deviceName}</strong> chiede di vedere il tuo schermo.
          </span>
          <button className="primary-button small" onClick={() => void screen.acceptIncomingRequest()}>
            Accetta e condividi
          </button>
          <button className="mini-btn" onClick={() => void screen.declineIncomingRequest()}>
            Rifiuta
          </button>
        </div>
      )}

      <div className="video-viewport">
        {screen.isScreenSharing && (
          <div className="video-player-wrap">
            <span className="video-tag">Mio Schermo in Trasmissione</span>
            <button
              className="fullscreen-toggle"
              onClick={() => screen.stopScreenShare()}
              title="Ferma la condivisione del mio schermo"
            >
              <VideoOff size={16} />
            </button>
            <video ref={localVideoRef} autoPlay playsInline muted className="actual-video" />
          </div>
        )}

        {screen.isViewingRemote && (
          <div
            className={`video-player-wrap ${screen.isFullScreen ? "fullscreen-mode" : ""}`}
            onDragOver={(event) => {
              if (!onDropFiles) return;
              event.preventDefault();
              setDragOverRemote(true);
            }}
            onDragLeave={() => setDragOverRemote(false)}
            onDrop={(event) => {
              setDragOverRemote(false);
              if (!onDropFiles) return;
              event.preventDefault();
              onDropFiles(event.dataTransfer.files);
            }}
          >
            <span className="video-tag">
              Schermo di {screen.activeRemoteName ?? "computer remoto"}
              {screen.isControllingRemote && (
                <span className="live-pill">
                  <i /> CONTROLLO ATTIVO
                </span>
              )}
            </span>
            <button
              className="fullscreen-toggle"
              onClick={() => screen.setIsFullScreen(!screen.isFullScreen)}
              title={screen.isFullScreen ? "Esci dall’ingrandimento" : "Schermo intero"}
            >
              <Maximize2 size={16} />
            </button>
            <button
              className="fullscreen-toggle"
              onClick={screen.toggleRemoteControl}
              title={
                screen.isControllingRemote
                  ? "Blocca il controllo remoto (Esc)"
                  : "Controlla lo schermo remoto (mouse e tastiera veri)"
              }
              style={{ right: "50px" }}
            >
              <MousePointer2 size={16} />
            </button>
            <button
              className="fullscreen-toggle"
              onClick={() => screen.disconnectRemote()}
              title="Disconnetti lo schermo remoto"
              style={{ right: "90px" }}
            >
              <X size={16} />
            </button>
            {/* autoPlay + muted: senza, Chrome blocca la riproduzione e
                l'overlay "clicca per riprodurre" copriva il video, bloccando
                anche il passaggio del mouse verso il controllo remoto. */}
            <video
              ref={remoteVideoRef}
              autoPlay
              muted
              playsInline
              className="actual-video"
              onClick={screen.playRemoteVideo}
              onLoadedMetadata={screen.playRemoteVideo}
            />
            {screen.needsPlay && (
              <button className="video-play-overlay" onClick={screen.playRemoteVideo}>
                Clicca per riprodurre lo schermo
              </button>
            )}
            {dragOverRemote && (
              <div className="video-play-overlay" aria-hidden="true">
                <UploadCloud size={18} /> Rilascia per inviare i file a{" "}
                {screen.activeRemoteName ?? "questo computer"}
              </div>
            )}
            {screen.isControllingRemote && screen.remoteHelperOutdated && (
              <div className="video-play-overlay" aria-hidden="true">
                L&apos;helper sull&apos;altro PC è obsoleto
                {screen.remoteHelperVersion ? ` (v${screen.remoteHelperVersion}` : ""}
                {screen.remoteHelperVersion ? ")" : ""}: alcuni comandi potrebbero non
                funzionare. Aggiorna con `npm run helper:start` su quel PC.
              </div>
            )}
            {screen.isControllingRemote && screen.remoteHelperTrusted === false && (
              <div className="video-play-overlay" aria-hidden="true">
                L&apos;helper sul PC che condivide risulta <b>senza permesso
                Accessibilità</b>: se il mouse non si muove, macOS sta scartando
                gli eventi. Sul PC che condivide: Impostazioni di Sistema →
                Privacy e Sicurezza → Accessibilità, abilita l&apos;app da cui hai
                avviato NODO (Terminale, VS Code…). L&apos;avviso sparisce da solo
                entro pochi secondi dalla concessione.
              </div>
            )}
            {screen.isControllingRemote && screen.lastInputInfo && (
              <span className="video-tag" style={{ top: "auto", bottom: "10px", fontFamily: "ui-monospace, Menlo, monospace" }}>
                ultimo invio: {screen.lastInputInfo.replace("input ", "")}
              </span>
            )}
            {screen.isControllingRemote && screen.remoteHelperUp === false && (
              <div className="video-play-overlay" aria-hidden="true">
                L&apos;altro PC non ha l&apos;helper nativo attivo: vedi lo schermo ma non lo
                controlli finché non lo avvii anche lì (`npm run helper:start`).
              </div>
            )}
            {screen.isControllingRemote && (
              <VirtualKeyboard onSend={screen.sendVirtualKey} />
            )}
          </div>
        )}

        {!screen.isScreenSharing && !screen.isViewingRemote && (
          <div className="video-placeholder">
            <Video size={36} />
            <strong>Nessuno schermo attivo in questo momento</strong>
            <span>
              {screen.canShareScreen ? (
                <>
                  Clicca su <b>&quot;Condividi Mio Schermo&quot;</b> per trasmettere il desktop di questo
                  PC, oppure chiedi di vedere lo schermo di un altro computer: dovrà accettare.
                </>
              ) : (
                <>Da questo dispositivo puoi guardare e controllare gli schermi degli altri computer.</>
              )}
            </span>
            <div className="video-placeholder-actions">
              {screen.canShareScreen && (
                <button className="primary-button small" onClick={() => void screen.startScreenShare()}>
                  <Video size={14} /> Condividi Mio Schermo
                </button>
              )}
              {otherDevice && deviceCanShareScreen(otherDevice) && (
                <button
                  className="secondary-button small"
                  onClick={() => void screen.requestScreenFrom(otherDevice)}
                  disabled={requestPending || alreadyViewingOther}
                  title="L'altro computer deve accettare la richiesta"
                >
                  <ScreenShare size={14} />
                  {requestPending
                    ? `Richiesta inviata a ${otherDevice.name}…`
                    : `Guarda schermo di ${otherDevice.name}`}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="remote-controls-box">
        <div className="helper-status-row">
          <span
            className={
              isTouchOnly
                ? "status-dot online"
                : screen.nativeHelperUp
                  ? "status-dot online"
                  : "status-dot offline"
            }
          />
          <span>
            {isTouchOnly &&
              "Stai guardando da un dispositivo touch: qui l'helper non serve. Il mouse vero si muove solo se l'helper è attivo sul PC che condivide lo schermo (`npm run helper:start` oppure il pacchetto client). Tocca e trascina sul video per controllare; per scrivere usa la tastiera virtuale qui sotto."}
            {!isTouchOnly && screen.nativeHelperUp === null && "Verifica helper nativo…"}
            {!isTouchOnly && screen.nativeHelperUp === true && screen.nativeHelperTrusted !== false && (
              "Helper nativo ATTIVO su questo PC — chi guarda il mio schermo può muovere mouse e tastiera veri"
            )}
            {!isTouchOnly && screen.nativeHelperUp === true && screen.nativeHelperTrusted === false && (
              <>
                Helper attivo ma <b>senza permesso Accessibilità</b>: macOS scarta i click.
                Impostazioni di Sistema → Privacy e Sicurezza → Accessibilità, abilita il
                terminale che avvia NODO e riavvialo.
              </>
            )}
            {!isTouchOnly && screen.nativeHelperUp === false &&
              "Helper nativo NON attivo su questo PC: se qualcuno guarda il mio schermo, il suo mouse non si muove. Esegui `npm run helper:start` su questa macchina (su quella del server lo fa già `npm run server`)."}
          </span>
        </div>
        {!isTouchOnly && screen.nativeHelperOutdated && (
          <div className="helper-status-row" role="alert">
            <span className="status-dot offline" />
            <span>
              Helper <b>obsoleto</b> su questo PC
              {screen.nativeHelperVersion ? <> (v{screen.nativeHelperVersion})</> : null}:
              questa app si aspetta la v{EXPECTED_HELPER_VERSION}. Aggiorna con
              `npm run helper:start`, altrimenti chi guarda questo schermo avrà
              comandi che non combaciano.
            </span>
          </div>
        )}
        <strong>
          Comandi Reali al computer selezionato:{" "}
          <em>{selectedDevice ? selectedDevice.name : "Nessuno"}</em>
        </strong>
        <div className="cmd-grid">
          <button
            className="cmd-btn"
            onClick={() => screen.sendCommand("beep")}
            disabled={!canCommand}
            title="Fa suonare un beep sul computer di destinazione"
          >
            Fai Suonare Beep
          </button>
          <button
            className="cmd-btn"
            onClick={() => {
              const message = window.prompt(
                "Messaggio da far comparire sull’altro PC:",
                "Controlla il file su NODO!",
              );
              if (message) screen.sendCommand("alert", message);
            }}
            disabled={!canCommand}
          >
            Invia Messaggio Pop-up
          </button>
          <button
            className="cmd-btn"
            onClick={() => {
              const url = window.prompt("URL da aprire nel browser dell’altro PC:", "https://github.com");
              if (url) screen.sendCommand("openUrl", url);
            }}
            disabled={!canCommand}
          >
            Apri Link sul suo Browser
          </button>
          <button
            className="cmd-btn"
            onClick={() => {
              const text = window.prompt(
                "Testo da copiare negli appunti dell’altro PC:",
                "Testo condiviso da NODO",
              );
              if (text) screen.sendCommand("clipboard", text);
            }}
            disabled={!canCommand}
          >
            Invia agli Appunti (Clipboard)
          </button>
        </div>
      </div>
    </div>
  );
}
