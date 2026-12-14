"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EXPECTED_HELPER_VERSION, apiFetch, storedToken } from "@/lib/client/api";
import { isHttpUrl, playRealBeep } from "@/lib/client/format";
import type {
  ApiDevice,
  IncomingSignal,
  RemoteCommand,
  RemoteCommandType,
  RemoteInputPayload,
} from "@/lib/client/types";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const HELPER_URL = "http://127.0.0.1:8899";

type PeerEntry = {
  offerer: RTCPeerConnection | null;
  receiver: RTCPeerConnection | null;
  pendingOffererCandidates: RTCIceCandidate[];
  pendingReceiverCandidates: RTCIceCandidate[];
  // I due canali di controllo vanno tenuti separati: quando entrambi i PC
  // condividono insieme, un solo riferimento veniva sovrascritto e l'input
  // finiva sul canale sbagliato (e sul PC sbagliato).
  /** Canale creato da me quando sono l'offerer (io condivido il mio schermo). */
  channelAsOfferer: RTCDataChannel | null;
  /** Canale ricevuto quando sono il receiver (io guardo lo schermo remoto). */
  channelAsReceiver: RTCDataChannel | null;
};

export type IncomingScreenRequest = {
  deviceKey: string;
  deviceName: string;
};

type Options = {
  thisDeviceKey: string;
  devices: ApiDevice[];
  selectedDevice: ApiDevice | null;
  httpsUrl: string;
  showToast: (message: string) => void;
  onCommandReceived: (command: RemoteCommand) => void;
};

function createPeerEntry(): PeerEntry {
  return {
    offerer: null,
    receiver: null,
    pendingOffererCandidates: [],
    pendingReceiverCandidates: [],
    channelAsOfferer: null,
    channelAsReceiver: null,
  };
}

/**
 * Tutta la parte WebRTC: condivisione schermo, ricezione dello stream,
 * controllo remoto (data channel) e comandi al computer selezionato.
 */
export function useScreenShare({
  thisDeviceKey,
  devices,
  selectedDevice,
  httpsUrl,
  showToast,
  onCommandReceived,
}: Options) {
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [isViewingRemote, setIsViewingRemote] = useState(false);
  const [needsPlay, setNeedsPlay] = useState(false);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [isControllingRemote, setIsControllingRemote] = useState(false);
  /** Dispositivo di cui sto guardando lo schermo (viewer): è lì che va l'input. */
  const [activeRemoteKey, setActiveRemoteKey] = useState<string | null>(null);
  const [activeRemoteName, setActiveRemoteName] = useState<string | null>(null);
  /** Richiesta di schermo inviata, in attesa che l'altro PC accetti. */
  const [pendingRequestKey, setPendingRequestKey] = useState<string | null>(null);
  /** Richiesta di schermo ricevuta: banner Accetta/Rifiuta finché non decido. */
  const [incomingRequest, setIncomingRequest] = useState<IncomingScreenRequest | null>(null);
  /** Stato dell'helper nativo sull'ALTRO PC, comunicato via data channel. */
  const [remoteHelperUp, setRemoteHelperUp] = useState<boolean | null>(null);
  const [remoteHelperVersion, setRemoteHelperVersion] = useState<string | null>(null);
  /** Helper sull'ALTRO PC attivo ma con eventi scartati dal sistema (macOS senza Accessibilità). */
  const [remoteHelperTrusted, setRemoteHelperTrusted] = useState<boolean | null>(null);
  /** Diagnosi visibile: ultimo evento di input tentato verso il canale (null = nessuno). */
  const [lastInputInfo, setLastInputInfo] = useState<string | null>(null);
  /** Versione del MIO helper quando /health risponde (null = non ancora rilevata). */
  const [nativeHelperVersion, setNativeHelperVersion] = useState<string | null>(null);
  const [nativeHelperUp, setNativeHelperUp] = useState<boolean | null>(null);
  const [nativeHelperTrusted, setNativeHelperTrusted] = useState<boolean | null>(null);
  const [screenError, setScreenError] = useState<string | null>(null);

  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Map<string, PeerEntry>>(new Map());

  // Ref sempre aggiornate: i callback WebRTC non devono usare closure vecchie.
  const devicesRef = useRef(devices);
  const deviceKeyRef = useRef(thisDeviceKey);
  const toastRef = useRef(showToast);
  const commandRef = useRef(onCommandReceived);
  const helperStateRef = useRef<"unknown" | "up" | "down">("unknown");
  const helperQueueRef = useRef<Promise<void>>(Promise.resolve());
  const helperPendingMoveRef = useRef(false);
  const activeRemoteKeyRef = useRef<string | null>(null);
  /** Anti-spam per gli avvisi "helper giù" rimandati al viewer via canale. */
  const lastHelperNoticeRef = useRef(0);
  const helperVersionRef = useRef<string | null>(null);
  const helperTrustedRef = useRef<boolean | null>(null);
  const lastInputNoticeRef = useRef(0);

  const setActiveRemote = useCallback((key: string | null, name?: string | null) => {
    activeRemoteKeyRef.current = key;
    setActiveRemoteKey(key);
    setActiveRemoteName(key ? (name ?? null) : null);
    if (!key) {
      setIsViewingRemote(false);
      setIsControllingRemote(false);
      setRemoteHelperUp(null);
      setRemoteHelperVersion(null);
      setRemoteHelperTrusted(null);
      setLastInputInfo(null);
    } else {
      setIsViewingRemote(true);
      setPendingRequestKey((pending) => (pending === key ? null : pending));
      setRemoteHelperUp(null);
      setRemoteHelperVersion(null);
      setRemoteHelperTrusted(null);
      setLastInputInfo(null);
    }
  }, []);

  useEffect(() => {
    devicesRef.current = devices;
  }, [devices]);

  useEffect(() => {
    deviceKeyRef.current = thisDeviceKey;
  }, [thisDeviceKey]);

  useEffect(() => {
    toastRef.current = showToast;
  }, [showToast]);

  useEffect(() => {
    commandRef.current = onCommandReceived;
  }, [onCommandReceived]);

  const getPeer = useCallback((key: string): PeerEntry => {
    const existing = peersRef.current.get(key);
    if (existing) return existing;
    const created = createPeerEntry();
    peersRef.current.set(key, created);
    return created;
  }, []);

  const sendSignal = useCallback(async (toKey: string, type: string, payload: unknown) => {
    try {
      const response = await apiFetch("/api/signals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromDeviceKey: deviceKeyRef.current,
          toDeviceKey: toKey,
          type,
          payload: typeof payload === "string" ? payload : JSON.stringify(payload),
        }),
      });
      if (!response.ok) {
        console.warn("[NODO] segnale rifiutato dal server:", response.status);
      }
    } catch (error) {
      console.warn("[NODO] invio segnale fallito:", error);
    }
  }, []);

  const checkNativeHelper = useCallback(async (force = false) => {
    if (!force && helperStateRef.current === "up") return;
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 1200);
      const response = await fetch(`${HELPER_URL}/health`, { signal: controller.signal });
      window.clearTimeout(timer);
      helperStateRef.current = response.ok ? "up" : "down";
      setNativeHelperUp(response.ok);
      if (response.ok) {
        const health = (await response.json().catch(() => null)) as { version?: string } | null;
        const version = typeof health?.version === "string" ? health.version : null;
        helperVersionRef.current = version;
        setNativeHelperVersion(version);
      } else {
        helperVersionRef.current = null;
        setNativeHelperVersion(null);
      }

      // Su macOS l'helper può essere attivo ma senza il permesso Accessibilità:
      // in quel caso gli eventi vengono scartati dal sistema e sembra rotto.
      if (response.ok) {
        try {
          const token = storedToken();
          const test = await fetch(`${HELPER_URL}/selftest`, {
            headers: token ? { "X-Nodo-Token": token } : {},
          });
          if (test.ok) {
            setNativeHelperTrusted(true);
            helperTrustedRef.current = true;
          } else if (test.status === 503) {
            setNativeHelperTrusted(false);
            helperTrustedRef.current = false;
          } else {
            setNativeHelperTrusted(null);
            helperTrustedRef.current = null;
          }
        } catch {
          setNativeHelperTrusted(null);
        }
      } else {
        setNativeHelperTrusted(null);
        helperTrustedRef.current = null;
      }
    } catch {
      helperStateRef.current = "down";
      setNativeHelperUp(false);
      setNativeHelperTrusted(null);
      helperTrustedRef.current = null;
      helperVersionRef.current = null;
      setNativeHelperVersion(null);
    }
  }, []);

  /**
   * Avvisa il viewer sullo stato del MIO helper: senza, chi guarda lo schermo
   * crede di controllare ma non succede nulla (l'helper è sul PC che condivide).
   */
  const notifyHelperStatus = useCallback((channel: RTCDataChannel | null, up: boolean) => {
    if (!channel || channel.readyState !== "open") return;
    const now = Date.now();
    if (now - lastHelperNoticeRef.current < 5000) return;
    lastHelperNoticeRef.current = now;
    try {
      channel.send(
        JSON.stringify({
          type: "status",
          helper: up ? "up" : "down",
          version: helperVersionRef.current,
          trusted: up ? helperTrustedRef.current : null,
        }),
      );
    } catch {
      // canale chiuso: il viewer se ne accorge dalla disconnessione
    }
  }, []);

  /**
   * Inoltra l'input ricevuto via data channel all'helper nativo locale.
   * Niente fallback DOM: prima gli eventi sintetici finivano nella pagina
   * NODO del PC remoto (click a caso su pulsanti sbagliati) dando l'illusione
   * che il controllo funzionasse. Se l'helper è giù, l'input si scarta e si
   * avvisa il viewer.
   */
  const forwardToNativeHelper = useCallback(
    (payload: RemoteInputPayload, replyChannel: RTCDataChannel | null = null) => {
      void checkNativeHelper();

      if (helperStateRef.current === "down") {
        notifyHelperStatus(replyChannel, false);
        return;
      }

      if (payload.type === "mousemove") {
        if (helperPendingMoveRef.current) return;
        helperPendingMoveRef.current = true;
      }

      helperQueueRef.current = helperQueueRef.current.then(async () => {
        if (payload.type === "mousemove") helperPendingMoveRef.current = false;
        if (helperStateRef.current === "down") {
          notifyHelperStatus(replyChannel, false);
          return;
        }
        try {
          const token = storedToken();
          const response = await fetch(`${HELPER_URL}/input`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(token ? { "X-Nodo-Token": token } : {}),
            },
            body: JSON.stringify(payload),
          });
          if (!response.ok) throw new Error(`helper ${response.status}`);
          notifyHelperStatus(replyChannel, true);
        } catch {
          helperStateRef.current = "down";
          setNativeHelperUp(false);
          notifyHelperStatus(replyChannel, false);
        }
      });
    },
    [checkNativeHelper, notifyHelperStatus],
  );

  /**
   * Messaggi sul data channel, da entrambi i lati della connessione:
   * - "input": il viewer mi chiede di muovere mouse/tastiera veri → helper locale
   * - "status": l'altro PC mi dice se il SUO helper è attivo
   * Il canale di risposta è quello stesso da cui è arrivato il messaggio.
   */
  const handleChannelMessage = useCallback(
    (channel: RTCDataChannel) => (event: MessageEvent) => {
      try {
        const message = JSON.parse(String(event.data)) as {
          type?: string;
          helper?: string;
          version?: string | null;
          trusted?: boolean | null;
          payload?: RemoteInputPayload;
        };
        if (message.type === "input" && message.payload) {
          forwardToNativeHelper(message.payload, channel);
        } else if (message.type === "status" && (message.helper === "up" || message.helper === "down")) {
          setRemoteHelperUp(message.helper === "up");
          setRemoteHelperVersion(typeof message.version === "string" ? message.version : null);
          setRemoteHelperTrusted(
            typeof message.trusted === "boolean" ? message.trusted : null,
          );
        }
      } catch {
        // messaggio non valido: ignorato
      }
    },
    [forwardToNativeHelper],
  );

  /** Gestione dei segnali in arrivo: comandi e handshake WebRTC. */
  const handleSignal = useCallback(
    async (signal: IncomingSignal) => {
      let parsed: Record<string, unknown> & { action?: string; text?: string; url?: string };
      try {
        parsed = JSON.parse(signal.payload) as typeof parsed;
      } catch {
        console.warn("[NODO] segnale con payload non valido:", signal.id);
        return;
      }

      const sender =
        devicesRef.current.find((device) => device.deviceKey === signal.fromDeviceKey)?.name ??
        "Altro computer";

      if (signal.type === "cmd") {
        if (parsed.action === "alert") {
          playRealBeep();
          toastRef.current(`Messaggio da ${sender}: "${parsed.text ?? ""}"`);
          commandRef.current({
            id: String(signal.id),
            fromName: sender,
            type: "alert",
            value: parsed.text,
            timestamp: Date.now(),
          });
        } else if (parsed.action === "beep") {
          playRealBeep();
          toastRef.current(`${sender} ha fatto suonare il tuo computer`);
        } else if (parsed.action === "openUrl") {
          if (typeof parsed.url === "string" && isHttpUrl(parsed.url)) {
            toastRef.current(`${sender} ti ha inviato un link: ${parsed.url}`);
            window.open(parsed.url, "_blank", "noopener,noreferrer");
          }
        } else if (parsed.action === "clipboard") {
          if (typeof parsed.text === "string" && navigator.clipboard?.writeText) {
            try {
              await navigator.clipboard.writeText(parsed.text);
              toastRef.current(`Testo copiato negli appunti da ${sender}`);
            } catch {
              toastRef.current("Il browser ha bloccato l'accesso agli appunti");
            }
          }
        } else if (parsed.action === "requestScreen") {
          // L'altro PC chiede di vedere il mio schermo (stile TeamViewer):
          // non posso aprire la cattura da solo, il browser vuole un click
          // qui e la scelta dello schermo. Mostro il banner Accetta/Rifiuta.
          setIncomingRequest({ deviceKey: signal.fromDeviceKey, deviceName: sender });
          toastRef.current(`${sender} chiede di vedere il tuo schermo`);
        } else if (parsed.action === "screenDeclined") {
          setPendingRequestKey((pending) =>
            pending === signal.fromDeviceKey ? null : pending,
          );
          toastRef.current(`${sender} ha rifiutato la condivisione schermo`);
        } else if (parsed.action === "bye") {
          // L'altro PC ha chiuso la sua parte: chiudo la mia, senza aspettare
          // che il video vada nero da solo.
          const entry = peersRef.current.get(signal.fromDeviceKey);
          if (entry) {
            entry.offerer?.close();
            entry.receiver?.close();
            peersRef.current.delete(signal.fromDeviceKey);
          }
          if (activeRemoteKeyRef.current === signal.fromDeviceKey) {
            remoteStreamRef.current = null;
            setActiveRemote(null);
          }
          setIncomingRequest((current) =>
            current?.deviceKey === signal.fromDeviceKey ? null : current,
          );
          setPendingRequestKey((pending) =>
            pending === signal.fromDeviceKey ? null : pending,
          );
          toastRef.current(`Connessione con ${sender} chiusa`);
        }
        return;
      }

      if (signal.type === "offer") {
        const entry = getPeer(signal.fromDeviceKey);
        const description = parsed as unknown as RTCSessionDescriptionInit;
        const existing = entry.receiver;

        if (existing && existing.signalingState !== "closed" && existing.remoteDescription) {
          try {
            await existing.setRemoteDescription(new RTCSessionDescription(description));
            const answer = await existing.createAnswer();
            await existing.setLocalDescription(answer);
            await sendSignal(signal.fromDeviceKey, "answer", answer);
          } catch (error) {
            console.error("[NODO] rinegoziazione non riuscita:", error);
          }
          for (const candidate of entry.pendingReceiverCandidates) {
            try {
              await existing.addIceCandidate(candidate);
            } catch {
              // candidato non più valido
            }
          }
          entry.pendingReceiverCandidates = [];
          return;
        }

        if (existing && existing.signalingState !== "closed") existing.close();

        const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        entry.receiver = peer;

        peer.ontrack = (event) => {
          if (event.streams[0]) {
            remoteStreamRef.current = event.streams[0];
          } else if (event.track) {
            if (!remoteStreamRef.current) remoteStreamRef.current = new MediaStream();
            remoteStreamRef.current.addTrack(event.track);
          }
          if (remoteVideoRef.current && remoteStreamRef.current) {
            const video = remoteVideoRef.current;
            if (video.srcObject !== remoteStreamRef.current) {
              video.srcObject = remoteStreamRef.current;
            }
            void video.play().catch(() => setNeedsPlay(true));
          }
          setActiveRemote(signal.fromDeviceKey, sender);
          setNeedsPlay(true);
          toastRef.current(`Schermo di ${sender} collegato`);

          event.track.onended = () => {
            if (activeRemoteKeyRef.current === signal.fromDeviceKey) {
              setActiveRemote(null);
            }
            toastRef.current("Lo schermo remoto è stato disconnesso");
          };
        };

        peer.onicecandidate = (event) => {
          if (event.candidate) void sendSignal(signal.fromDeviceKey, "candidate", event.candidate);
        };

        peer.ondatachannel = (event) => {
          const channel = event.channel;
          entry.channelAsReceiver = channel;
          // Il receiver DEVE gestire i messaggi in arrivo: l'offerer remoto
          // (il viewer di questa direzione) manda input e stati qui. Prima
          // mancava onmessage e, quando entrambi i PC condividevano insieme,
          // l'input si perdeva nel canale sbagliato.
          channel.onmessage = handleChannelMessage(channel);
          channel.onclose = () => {
            if (entry.channelAsReceiver === channel) entry.channelAsReceiver = null;
          };
        };

        peer.onconnectionstatechange = () => {
          if (peer.connectionState === "failed" || peer.connectionState === "closed") {
            if (activeRemoteKeyRef.current === signal.fromDeviceKey) {
              setActiveRemote(null);
            }
            toastRef.current(`Connessione con ${sender} caduta`);
          }
        };

        await peer.setRemoteDescription(new RTCSessionDescription(description));
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        await sendSignal(signal.fromDeviceKey, "answer", answer);

        for (const candidate of entry.pendingReceiverCandidates) {
          try {
            await peer.addIceCandidate(candidate);
          } catch {
            // candidato non più valido
          }
        }
        entry.pendingReceiverCandidates = [];
        return;
      }

      if (signal.type === "answer") {
        const entry = peersRef.current.get(signal.fromDeviceKey);
        const peer = entry?.offerer;
        if (!entry || !peer || peer.signalingState !== "have-local-offer") return;

        try {
          await peer.setRemoteDescription(
            new RTCSessionDescription(parsed as unknown as RTCSessionDescriptionInit),
          );
          toastRef.current(`Schermo di ${sender} condiviso con te`);
          for (const candidate of entry.pendingOffererCandidates) {
            try {
              await peer.addIceCandidate(candidate);
            } catch {
              // candidato non più valido
            }
          }
          entry.pendingOffererCandidates = [];
        } catch (error) {
          console.error("[NODO] risposta non applicata:", error);
        }
        return;
      }

      if (signal.type === "candidate") {
        const entry = getPeer(signal.fromDeviceKey);
        const candidate = new RTCIceCandidate(parsed as unknown as RTCIceCandidateInit);

        if (entry.offerer && entry.offerer.signalingState !== "closed") {
          if (entry.offerer.remoteDescription) {
            try {
              await entry.offerer.addIceCandidate(candidate);
            } catch {
              // candidato non più valido
            }
          } else {
            entry.pendingOffererCandidates.push(candidate);
          }
        }

        if (entry.receiver && entry.receiver.signalingState !== "closed") {
          if (entry.receiver.remoteDescription) {
            try {
              await entry.receiver.addIceCandidate(candidate);
            } catch {
              // candidato non più valido
            }
          } else {
            entry.pendingReceiverCandidates.push(candidate);
          }
        }

        if (!entry.offerer && !entry.receiver) entry.pendingOffererCandidates.push(candidate);
      }
    },
    [getPeer, sendSignal, handleChannelMessage, setActiveRemote],
  );

  // L'helper può partire dopo la pagina (o i permessi macOS arrivare dopo
  // l'avvio): ricontrolla finché non è attivo E attendibile. Prima il polling
  // si fermava a "helper up" e lo stato trusted restava quello del primo
  // controllo — l'avviso "senza Accessibilità" usciva per sempre anche dopo
  // aver concesso il permesso, mentre i click nel frattempo funzionavano.
  useEffect(() => {
    if (nativeHelperUp === true && nativeHelperTrusted !== false) return;
    const timer = window.setInterval(() => void checkNativeHelper(true), 10_000);
    return () => window.clearInterval(timer);
  }, [checkNativeHelper, nativeHelperUp, nativeHelperTrusted]);

  /**
   * Ferma SOLO la mia condivisione (quello che gli altri vedono di me).
   * Prima chiudeva anche la visione remota: se guardavo uno schermo e
   * fermavo il mio, cadeva tutto. Avvisa i viewer con un "bye" esplicito.
   */
  const stopScreenShare = useCallback(() => {
    const wasSharing = Boolean(localStreamRef.current);
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) track.stop();
      localStreamRef.current = null;
    }
    for (const [key, entry] of peersRef.current.entries()) {
      if (entry.offerer) {
        void sendSignal(key, "cmd", { action: "bye" });
        entry.offerer.close();
        entry.offerer = null;
        entry.channelAsOfferer = null;
        entry.pendingOffererCandidates = [];
      }
    }
    setIsScreenSharing(false);
    if (wasSharing) toastRef.current("Condivisione schermo interrotta");
  }, [sendSignal]);

  /** Chiude solo la visione remota (quello che IO vedo dell'altro PC). */
  const disconnectRemote = useCallback(() => {
    const key = activeRemoteKeyRef.current;
    if (!key) return;
    const entry = peersRef.current.get(key);
    void sendSignal(key, "cmd", { action: "bye" });
    entry?.receiver?.close();
    if (entry) {
      entry.receiver = null;
      entry.channelAsReceiver = null;
      entry.pendingReceiverCandidates = [];
    }
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    remoteStreamRef.current = null;
    setActiveRemote(null);
    toastRef.current("Schermo remoto disconnesso");
  }, [sendSignal, setActiveRemote]);

  const connectStreamToDevice = useCallback(
    async (targetKey: string, stream: MediaStream) => {
      const entry = getPeer(targetKey);
      const existing = entry.offerer;

      if (existing && existing.signalingState !== "closed") {
        if (existing.signalingState === "have-local-offer" || existing.signalingState === "stable") {
          // addTrack accende onnegotiationneeded: la nuova offerta parte da lì.
          // Prima si aggiungeva la traccia e si tornava indietro in silenzio:
          // il secondo PC non vedeva mai lo schermo.
          for (const track of stream.getTracks()) {
            if (!existing.getSenders().find((sender) => sender.track === track)) {
              existing.addTrack(track, stream);
            }
          }
          return;
        }
        existing.close();
        entry.offerer = null;
        entry.channelAsOfferer = null;
      }

      const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      entry.offerer = peer;

      for (const track of stream.getTracks()) peer.addTrack(track, stream);

      const channel = peer.createDataChannel("control", { ordered: true });
      entry.channelAsOfferer = channel;
      channel.onmessage = handleChannelMessage(channel);
      channel.onclose = () => {
        if (entry.channelAsOfferer === channel) entry.channelAsOfferer = null;
      };

      peer.onicecandidate = (event) => {
        if (event.candidate) void sendSignal(targetKey, "candidate", event.candidate);
      };

      peer.onnegotiationneeded = async () => {
        if (peer.signalingState !== "stable" || peer.connectionState === "closed") return;
        try {
          const renegotiated = await peer.createOffer();
          await peer.setLocalDescription(renegotiated);
          await sendSignal(targetKey, "offer", renegotiated);
        } catch {
          // la creazione dell'offerta iniziale qui sotto copre il primo giro
        }
      };

      peer.oniceconnectionstatechange = () => {
        if (peer.iceConnectionState === "failed" && peer.signalingState === "stable") {
          // Un intoppo di rete non deve uccidere la sessione per sempre.
          peer.restartIce();
        }
      };

      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await sendSignal(targetKey, "offer", offer);
    },
    [getPeer, handleChannelMessage, sendSignal],
  );

  const resolveShareTarget = useCallback(
    (overrideKey?: string) => {
      if (overrideKey && overrideKey !== deviceKeyRef.current) {
        return (
          devicesRef.current.find((device) => device.deviceKey === overrideKey) ?? {
            deviceKey: overrideKey,
            name: "Altro computer",
          }
        );
      }
      if (selectedDevice && selectedDevice.deviceKey !== thisDeviceKey) return selectedDevice;
      return (
        devicesRef.current.find(
          (device) => device.deviceKey !== thisDeviceKey && device.status === "online",
        ) ?? null
      );
    },
    [selectedDevice, thisDeviceKey],
  );

  const startScreenShare = useCallback(
    async (targetKeyOverride?: string) => {
      setScreenError(null);

      // Già in trasmissione: riuso lo stream e lo collego anche al nuovo PC
      // (è il caso dell'Accetta su una richiesta arrivata mentre condivido).
      if (localStreamRef.current) {
        const target = resolveShareTarget(targetKeyOverride);
        if (!target) {
          toastRef.current("Nessun altro computer online: apri NODO su un secondo PC");
          return;
        }
        await connectStreamToDevice(target.deviceKey, localStreamRef.current);
        toastRef.current(`Schermo condiviso anche con ${target.name}`);
        return;
      }

      const isSecureContext =
        window.location.protocol === "https:" ||
        ["localhost", "127.0.0.1", "::1", "[::1]"].includes(window.location.hostname);
      if (!isSecureContext) {
        setScreenError(
          `La condivisione schermo richiede HTTPS. Apri ${httpsUrl} su questo e sull'altro dispositivo.`,
        );
        return;
      }
      // Piattaforma per messaggi giusti: lo userAgent di iPhone/iPad contiene
      // "Mac OS X" e faceva scattare l'avviso macOS anche su iOS.
      const ua = navigator.userAgent;
      const isAndroid = /Android/i.test(ua);
      const isIOS = /iPhone|iPad|iPod/i.test(ua);
      const isMacDesktop =
        /Macintosh/.test(ua) || (/Mac OS X/.test(ua) && !isIOS && !isAndroid);
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setScreenError(
          isIOS
            ? "iPhone/iPad: Safari non espone la cattura dello schermo alle pagine web, quindi da qui non puoi condividere questo schermo. Puoi però guardare e controllare gli altri dispositivi."
            : isAndroid
              ? "Chrome su Android non espone la cattura dello schermo alle pagine web (è una limitazione del browser, non un permesso mancante): da questo telefono puoi guardare e controllare gli altri dispositivi, ma non puoi condividere il suo schermo. Per condividere uno schermo usa un computer."
              : "getDisplayMedia non supportato: usa Chrome, Edge o Firefox desktop recenti.",
        );
        return;
      }
      // Niente blocco mobile a priori: Android Chrome recente espone
      // getDisplayMedia con il selettore di sistema; se il browser ce l'ha,
      // proviamoci — sarà il selettore/permesso a decidere.
      if (isMacDesktop) {
        toastRef.current(
          "macOS: nel selettore scegli l'intero schermo. Se non appare, abilita la Registrazione schermo per il browser.",
        );
      } else if (isAndroid) {
        toastRef.current(
          "Si apre il selettore di sistema Android: scegli lo schermo intero e conferma la registrazione.",
        );
      }

      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            cursor: "always",
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30, max: 30 },
          } as MediaTrackConstraints,
          audio: false,
        });

        const track = stream.getVideoTracks()[0];
        // "detail" = testo nitido per desktop/testo, invece del morphing da video.
        if (track && "contentHint" in track) track.contentHint = "detail";

        localStreamRef.current = stream;
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
          void localVideoRef.current.play().catch(() => {});
        }
        setIsScreenSharing(true);
        toastRef.current("Condivisione schermo avviata");

        if (track) track.onended = () => stopScreenShare();

        // Le coordinate sono normalizzate sullo schermo intero: se si condivide
        // una sola finestra il mouse remoto finirebbe nel punto sbagliato.
        const surface = (track?.getSettings?.() as { displaySurface?: string } | undefined)
          ?.displaySurface;
        if (surface && surface !== "monitor") {
          toastRef.current(
            "Stai condividendo una finestra o una scheda: per cliccare ovunque scegli «Schermo intero» nel selettore.",
          );
        }

        const target = resolveShareTarget(targetKeyOverride);
        if (!target) {
          toastRef.current("Nessun altro computer online: apri NODO su un secondo PC");
          return;
        }

        await connectStreamToDevice(target.deviceKey, stream);
      } catch (error) {
        const failure = error as { name?: string; message?: string };
        localStreamRef.current?.getTracks().forEach((track) => track.stop());
        localStreamRef.current = null;

        if (failure.name === "NotAllowedError") {
          setScreenError(
            isAndroid
              ? "Permesso di registrazione negato o annullato: quando Android chiede di registrare/condividere lo schermo, tocca Consenti (o Avvia) e riprova — senza quel consenso Chrome non consegna il video."
              : isMacDesktop
                ? "Permesso negato su macOS: Impostazioni di Sistema > Privacy e Sicurezza > Registrazione Schermo, abilita il browser e riprova."
                : "Permesso di condivisione schermo negato. Riprova e conferma la selezione.",
          );
        } else if (failure.name === "NotSupportedError" || failure.name === "TypeError") {
          setScreenError(`Questo browser non permette la cattura schermo. Prova da ${httpsUrl}.`);
        } else {
          setScreenError(
            `Errore condivisione schermo: ${failure.message ?? failure.name ?? "sconosciuto"}`,
          );
        }
      }
    },
    [connectStreamToDevice, httpsUrl, resolveShareTarget, stopScreenShare],
  );

  /**
   * Canale verso il PC di cui sto guardando lo schermo. Prima si prendeva
   * "il primo canale aperto": con più PC (o condivisioni in entrambi i sensi)
   * l'input poteva partire verso il computer sbagliato.
   * Si preferisce il canale da receiver (creato da chi condivide); se è
   * chiuso, quello da offerer verso lo stesso PC resta comunque valido,
   * perché entrambi i canali terminano sulla stessa macchina.
   */
  const findOpenChannel = useCallback((): RTCDataChannel | null => {
    const key = activeRemoteKeyRef.current;
    if (!key) return null;
    const entry = peersRef.current.get(key);
    const channel = entry?.channelAsReceiver ?? entry?.channelAsOfferer ?? null;
    return channel?.readyState === "open" ? channel : null;
  }, []);

  // Inoltro mouse/tastiera quando il controllo remoto è attivo.
  useEffect(() => {
    if (!isControllingRemote || !isViewingRemote) return;
    const video = remoteVideoRef.current;
    if (!video) return;

    // Il <video> mantiene le proporzioni dello schermo remoto: sopra/sotto (o
    // ai lati) restano bande nere. Normalizzando sul rettangolo dell'elemento,
    // ogni click finiva spostato rispetto al punto reale.
    const contentRect = () => {
      const rect = video.getBoundingClientRect();
      const vw = video.videoWidth || rect.width;
      const vh = video.videoHeight || rect.height;
      const scale = Math.min(rect.width / vw, rect.height / vh) || 1;
      const width = vw * scale;
      const height = vh * scale;
      return {
        left: rect.left + (rect.width - width) / 2,
        top: rect.top + (rect.height - height) / 2,
        width,
        height,
      };
    };

    const sendPayload = (payload: Record<string, unknown>) => {
      const channel = findOpenChannel();
      const type = String(payload.type ?? "");
      const isMove = type === "mousemove";
      const now = Date.now();
      if (!isMove || now - lastInputNoticeRef.current > 400) {
        lastInputNoticeRef.current = now;
        const coords =
          typeof payload.x === "number" && typeof payload.y === "number"
            ? ` ${payload.x.toFixed(2)}, ${payload.y.toFixed(2)}`
            : "";
        setLastInputInfo(
          channel ? `input ${type}${coords} → inviato` : `input ${type}${coords} → canale non aperto`,
        );
      }
      if (!channel) return;
      try {
        channel.send(JSON.stringify({ type: "input", payload }));
      } catch {
        // canale chiuso a metà invio: la disconnessione arriva dagli eventi peer
      }
    };

    const sendInput = (
      type: string,
      x: number,
      y: number,
      extra: Record<string, unknown> = {},
    ) => {
      const rect = contentRect();
      const normalizedX = Math.max(0, Math.min(1, (x - rect.left) / rect.width));
      const normalizedY = Math.max(0, Math.min(1, (y - rect.top) / rect.height));
      sendPayload({ type, x: normalizedX, y: normalizedY, ...extra });
    };

    const releaseAll = () => sendPayload({ type: "releaseall" });

    // Pointer Events unificano mouse, tocco e penna: da telefono un tap deve
    // diventare mousedown/mouseup e un trascinamento deve muoversi solo
    // mentre il dito è premuto. Gli eventi mouse classici da telefono non
    // arrivano (niente hover, touchmove non li genera), quindi prima il
    // controllo da smartphone era praticamente solo "guardare".
    const activePointers = new Set<number>();

    // mousemove coalesciato a un invio per frame: senza, il data channel si
    // intasa di centinaia di eventi al secondo e il mouse remoto resta indietro.
    let moveFrame = 0;
    let pendingMove: {
      x: number; y: number; buttons: number;
      ctrlKey: boolean; altKey: boolean; shiftKey: boolean;
    } | null = null;
    const queueMove = (event: PointerEvent) => {
      pendingMove = {
        x: event.clientX,
        y: event.clientY,
        buttons: event.buttons,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
      };
      if (moveFrame) return;
      moveFrame = window.requestAnimationFrame(() => {
        moveFrame = 0;
        if (!pendingMove) return;
        const move = pendingMove;
        pendingMove = null;
        sendInput("mousemove", move.x, move.y, move);
      });
    };
    const flushMove = () => {
      if (!pendingMove) return;
      const move = pendingMove;
      pendingMove = null;
      sendInput("mousemove", move.x, move.y, move);
    };

    const onPointerMove = (event: PointerEvent) => {
      // Mouse: hover incluso. Touch/penna: solo mentre il puntatore è premuto
      // (altrimenti ogni swipe/scroll della pagina muoverebbe il mouse remoto).
      if (event.pointerType !== "mouse" && !activePointers.has(event.pointerId)) return;
      queueMove(event);
    };
    const onPointerDown = (event: PointerEvent) => {
      flushMove();
      activePointers.add(event.pointerId);
      sendInput("mousedown", event.clientX, event.clientY, {
        button: event.pointerType === "mouse" ? event.button : 0,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
      });
    };
    // up/cancel sulla WINDOW, non sul video: se rilasci il trascinamento fuori
    // dal riquadro (o il sistema annulla il tocco), sul remoto il pulsante
    // restava premuto per sempre.
    const onPointerUp = (event: PointerEvent) => {
      flushMove();
      activePointers.delete(event.pointerId);
      sendInput("mouseup", event.clientX, event.clientY, {
        button: event.pointerType === "mouse" ? event.button : 0,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
      });
    };
    // Niente eventi "click"/"dblclick" separati: mouseup+mousedown li generano
    // già lato sistema operativo remoto. Mandarli produceva una seconda
    // pressione/raccolta per click (ogni click apriva/chiudeva due volte).
    const onWheel = (event: WheelEvent) =>
      sendInput("wheel", event.clientX, event.clientY, {
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaZ: event.deltaZ,
      });
    const onContextMenu = (event: Event) => event.preventDefault();

    const onKeyDown = (event: KeyboardEvent) => {
      // Esc esce dal controllo: altrimenti la tastiera locale è intrappolata
      // (ogni tasto veniva preventDefault-ato) senza via d'uscita.
      if (event.key === "Escape" && !event.repeat) {
        releaseAll();
        setIsControllingRemote(false);
        toastRef.current("Controllo remoto disattivato (Esc)");
        return;
      }
      if (!findOpenChannel()) return;
      event.preventDefault();
      sendPayload({
        type: "keydown",
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
      });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!findOpenChannel()) return;
      event.preventDefault();
      sendPayload({
        type: "keyup",
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
      });
    };

    // Perdita di focus/scheda a metà scorciatoia: rilascia tutto sul remoto,
    // altrimenti Ctrl/Cmd restano premuti e la tastiera remota sembra bloccata.
    const onBlur = () => releaseAll();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") releaseAll();
    };

    // Senza, un trascinamento da telefono fa scroll alla pagina invece di
    // trascinare sul PC remoto (pull-to-refresh compreso).
    video.style.touchAction = "none";
    video.addEventListener("pointermove", onPointerMove);
    video.addEventListener("pointerdown", onPointerDown);
    video.addEventListener("wheel", onWheel);
    video.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      if (moveFrame) window.cancelAnimationFrame(moveFrame);
      // Uscire dal controllo (toggle, disconnessione) non deve lasciare
      // pulsanti o modificatori premuti sul PC remoto.
      releaseAll();
      video.style.touchAction = "";
      video.removeEventListener("pointermove", onPointerMove);
      video.removeEventListener("pointerdown", onPointerDown);
      video.removeEventListener("wheel", onWheel);
      video.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [findOpenChannel, isControllingRemote, isViewingRemote]);

  // Il video remoto viene montato condizionalmente: imposto srcObject qui,
  // una sola volta per elemento.
  useEffect(() => {
    if (!isViewingRemote) return;
    const video = remoteVideoRef.current;
    if (!video || !remoteStreamRef.current) return;
    if (video.srcObject !== remoteStreamRef.current) {
      video.srcObject = remoteStreamRef.current;
    }
    void video
      .play()
      .then(() => setNeedsPlay(false))
      .catch(() => setNeedsPlay(true));
  }, [isViewingRemote]);

  const sendCommandTo = useCallback(
    async (device: ApiDevice, type: RemoteCommandType, value?: string) => {
      if (device.deviceKey === deviceKeyRef.current) {
        toastRef.current("Non puoi inviare comandi a questo stesso computer");
        return;
      }

      const payload: { action: RemoteCommandType; text?: string; url?: string } = { action: type };
      if (type === "alert" || type === "clipboard") payload.text = value || "Ciao da NODO!";
      if (type === "openUrl") {
        const url = value || "https://www.google.com";
        if (!isHttpUrl(url)) {
          toastRef.current("Sono ammessi solo indirizzi http/https");
          return;
        }
        payload.url = url;
      }

      await sendSignal(device.deviceKey, "cmd", payload);
      toastRef.current(`Comando inviato a ${device.name}`);
    },
    [sendSignal],
  );

  const sendCommand = useCallback(
    (type: RemoteCommandType, value?: string) => {
      if (!selectedDevice) {
        toastRef.current("Seleziona prima un ALTRO computer della lista");
        return;
      }
      void sendCommandTo(selectedDevice, type, value);
    },
    [selectedDevice, sendCommandTo],
  );

  const sendVirtualKey = useCallback(
    async (code: string, key: string) => {
      const channel = findOpenChannel();
      if (!channel) return;
      channel.send(JSON.stringify({ type: "input", payload: { type: "keydown", key, code } }));
      await new Promise((resolve) => setTimeout(resolve, 30));
      channel.send(JSON.stringify({ type: "input", payload: { type: "keyup", key, code } }));
    },
    [findOpenChannel],
  );

  const toggleRemoteControl = useCallback(() => {
    setIsControllingRemote((current) => !current);
  }, []);

  /**
   * Chiedo a un altro PC di condividere il suo schermo (stile TeamViewer).
   * L'altro PC deve accettare con un click: il browser non permette di
   * avviare getDisplayMedia da remoto, e va bene così.
   */
  const requestScreenFrom = useCallback(
    async (device: ApiDevice) => {
      if (device.deviceKey === deviceKeyRef.current) return;
      if (activeRemoteKeyRef.current === device.deviceKey) {
        toastRef.current(`Stai già guardando lo schermo di ${device.name}`);
        return;
      }
      setPendingRequestKey(device.deviceKey);
      await sendSignal(device.deviceKey, "cmd", { action: "requestScreen" });
      toastRef.current(`Richiesta inviata a ${device.name}: deve accettare per condividere`);
    },
    [sendSignal],
  );

  const acceptIncomingRequest = useCallback(async () => {
    if (!incomingRequest) return;
    const targetKey = incomingRequest.deviceKey;
    setIncomingRequest(null);
    // Il click su Accetta è il gesto utente che getDisplayMedia richiede.
    await startScreenShare(targetKey);
  }, [incomingRequest, startScreenShare]);

  const declineIncomingRequest = useCallback(async () => {
    if (!incomingRequest) return;
    const targetKey = incomingRequest.deviceKey;
    setIncomingRequest(null);
    await sendSignal(targetKey, "cmd", { action: "screenDeclined" });
  }, [incomingRequest, sendSignal]);

  // Una richiesta senza risposta non deve restare "in attesa" per sempre.
  useEffect(() => {
    if (!pendingRequestKey) return;
    const timer = window.setTimeout(() => {
      setPendingRequestKey((pending) => (pending === pendingRequestKey ? null : pending));
      toastRef.current("Nessuna risposta dall'altro computer: richiesta scaduta");
    }, 60_000);
    return () => window.clearTimeout(timer);
  }, [pendingRequestKey]);

  /** Il componente possiede gli elementi <video> e li registra qui. */
  const registerVideos = useCallback(
    (local: HTMLVideoElement | null, remote: HTMLVideoElement | null) => {
      localVideoRef.current = local;
      remoteVideoRef.current = remote;
      // Riassegnare srcObject a ogni render riavviava il media element: lo
      // schermo remoto andava nero a ogni aggiornamento della lista dispositivi.
      if (local && localStreamRef.current && local.srcObject !== localStreamRef.current) {
        local.srcObject = localStreamRef.current;
        void local.play().catch(() => {});
      }
      if (remote && remoteStreamRef.current && remote.srcObject !== remoteStreamRef.current) {
        remote.srcObject = remoteStreamRef.current;
        void remote
          .play()
          .then(() => setNeedsPlay(false))
          .catch(() => setNeedsPlay(true));
      }
    },
    [],
  );

  const playRemoteVideo = useCallback(() => {
    const video = remoteVideoRef.current;
    if (!video) return;
    void video
      .play()
      .then(() => setNeedsPlay(false))
      .catch((error: unknown) => console.warn("[NODO] play non riuscito:", error));
  }, []);

  // Helper di versione diversa da quella attesa: il protocollo eventi può
  // non combaciare (es. manca releaseall) e il controllo sembra rotto senza
  // un perché. L'UI lo dice in chiaro invece di lasciare indovinare.
  const nativeHelperOutdated =
    nativeHelperUp === true && nativeHelperVersion !== EXPECTED_HELPER_VERSION;
  const remoteHelperOutdated =
    remoteHelperUp === true && remoteHelperVersion !== EXPECTED_HELPER_VERSION;

  return {
    // stato
    isScreenSharing,
    isViewingRemote,
    needsPlay,
    isFullScreen,
    isControllingRemote,
    activeRemoteKey,
    activeRemoteName,
    pendingRequestKey,
    incomingRequest,
    remoteHelperUp,
    remoteHelperVersion,
    remoteHelperOutdated,
    remoteHelperTrusted,
    lastInputInfo,
    nativeHelperVersion,
    nativeHelperOutdated,
    nativeHelperUp,
    nativeHelperTrusted,
    screenError,
    // elementi video
    registerVideos,
    playRemoteVideo,
    // azioni
    startScreenShare,
    stopScreenShare,
    disconnectRemote,
    requestScreenFrom,
    acceptIncomingRequest,
    declineIncomingRequest,
    sendCommand,
    sendCommandTo,
    sendVirtualKey,
    toggleRemoteControl,
    setNeedsPlay,
    setIsFullScreen,
    handleSignal,
  };
}

export type ScreenShareState = ReturnType<typeof useScreenShare>;
