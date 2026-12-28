import type { CallIceServer } from './types';

/**
 * Free private WebRTC call helpers.
 *
 * Signaling travels over the backend `/ws/call` WebSocket endpoint; audio is
 * peer-to-peer (with public STUN and optional server-configured TURN). Nothing
 * here ever sees or shares a phone number.
 */

export const CALL_RING_TIMEOUT_SEC = 25;
export const CALL_MAX_DURATION_SEC = 120;

export const DEFAULT_CALL_ICE_SERVERS: CallIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/**
 * Resolves the signaling WebSocket URL from `VITE_API_URL` (https -> wss,
 * http -> ws) and appends `/ws/call`. Falls back to `window.location` for
 * local development through the Vite proxy.
 */
export function buildCallWebSocketUrl(roomId: string, token: string): string {
  const configured = (import.meta.env.VITE_API_URL?.trim() || '').replace(/\/+$/, '');

  let base = window.location.origin;
  if (configured) {
    if (/^(?:https?|wss?):\/\//i.test(configured)) {
      base = configured;
    } else {
      base = window.location.origin;
    }
  }

  let url: URL;
  try {
    url = new URL('/ws/call', base);
  } catch {
    url = new URL('/ws/call', window.location.origin);
  }

  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';

  url.searchParams.set('roomId', roomId);
  url.searchParams.set('token', token);
  return url.toString();
}

export interface CallSignalMessage {
  type: string;
  [key: string]: unknown;
}

export interface CallPeerHandlers {
  onIceCandidate: (candidate: RTCIceCandidateInit) => void;
  onRemoteStream: (stream: MediaStream) => void;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
}

/** Creates a peer connection with the local microphone tracks attached. */
export function createCallPeerConnection(
  iceServers: CallIceServer[] | undefined,
  localStream: MediaStream,
  handlers: CallPeerHandlers,
): RTCPeerConnection {
  const servers = iceServers && iceServers.length > 0 ? iceServers : DEFAULT_CALL_ICE_SERVERS;
  const configuration: RTCConfiguration = {
    iceServers: servers.map((server) => ({
      urls: server.urls,
      ...(server.username ? { username: server.username } : {}),
      ...(server.credential ? { credential: server.credential } : {}),
    })),
  };

  const pc = new RTCPeerConnection(configuration);
  for (const track of localStream.getTracks()) {
    pc.addTrack(track, localStream);
  }

  pc.onicecandidate = (event) => {
    if (event.candidate) handlers.onIceCandidate(event.candidate.toJSON());
  };

  pc.ontrack = (event) => {
    const stream = event.streams[0] ?? new MediaStream([event.track]);
    handlers.onRemoteStream(stream);
  };

  pc.onconnectionstatechange = () => {
    handlers.onConnectionStateChange?.(pc.connectionState);
  };

  return pc;
}

/** Stops every track on a media stream safely. */
export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      /* track may already be ended */
    }
  }
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
    return 'audio/webm;codecs=opus';
  }
  if (MediaRecorder.isTypeSupported('audio/mp4')) {
    return 'audio/mp4';
  }
  return '';
}

/**
 * Owner-side dual-stream recorder. Mixes the local microphone and the remote
 * peer into a single low-bitrate track via Web Audio, then records it with
 * MediaRecorder (webm/opus with an mp4 fallback) at 24 kbps.
 */
export class DualStreamRecorder {
  private readonly localStream: MediaStream;
  private readonly remoteStream: MediaStream;
  private readonly onError?: (error: unknown) => void;
  private audioContext: AudioContext | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private sources: MediaStreamAudioSourceNode[] = [];
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private stopPromise: Promise<Blob | null> | null = null;
  private started = false;

  constructor(options: {
    localStream: MediaStream;
    remoteStream: MediaStream;
    onError?: (error: unknown) => void;
  }) {
    this.localStream = options.localStream;
    this.remoteStream = options.remoteStream;
    this.onError = options.onError;
  }

  get isRecording(): boolean {
    return this.started && this.recorder?.state !== 'inactive';
  }

  start(): boolean {
    if (this.started) return true;
    if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return false;

    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      const context = new AudioCtx();
      const destination = context.createMediaStreamDestination();
      const localSource = context.createMediaStreamSource(this.localStream);
      const remoteSource = context.createMediaStreamSource(this.remoteStream);
      localSource.connect(destination);
      remoteSource.connect(destination);

      const mimeType = pickRecorderMimeType();
      const recorderOptions: MediaRecorderOptions = { audioBitsPerSecond: 24000 };
      if (mimeType) recorderOptions.mimeType = mimeType;
      const recorder = new MediaRecorder(destination.stream, recorderOptions);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) this.chunks.push(event.data);
      };
      recorder.onerror = (event) => {
        this.onError?.(event);
      };
      recorder.onstop = () => {
        const blob = this.chunks.length
          ? new Blob(this.chunks, { type: recorder.mimeType || mimeType || 'audio/webm' })
          : null;
        this.chunks = [];
        this.cleanupAudioGraph();
        this.resolveStop?.(blob);
      };

      recorder.start(1000);
      this.audioContext = context;
      this.destination = destination;
      this.sources = [localSource, remoteSource];
      this.recorder = recorder;
      this.started = true;
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
      return true;
    } catch (err) {
      this.onError?.(err);
      this.cleanupAudioGraph();
      return false;
    }
  }

  /** Stops recording and resolves with the recorded audio blob (if any). */
  stop(): Promise<Blob | null> {
    if (!this.started || !this.recorder) {
      return Promise.resolve(null);
    }
    if (this.stopPromise) return this.stopPromise;

    this.stopPromise = new Promise<Blob | null>((resolve) => {
      this.resolveStop = resolve;
      const recorder = this.recorder;
      if (!recorder || recorder.state === 'inactive') {
        const blob = this.chunks.length
          ? new Blob(this.chunks, { type: recorder?.mimeType || 'audio/webm' })
          : null;
        this.chunks = [];
        this.cleanupAudioGraph();
        resolve(blob);
        return;
      }
      try {
        recorder.stop();
      } catch {
        this.cleanupAudioGraph();
        resolve(null);
      }
    });
    return this.stopPromise;
  }

  /** Synchronous best-effort cleanup for unmount without awaiting a blob. */
  dispose(): void {
    try {
      if (this.recorder && this.recorder.state !== 'inactive') {
        this.recorder.onstop = null;
        this.recorder.ondataavailable = null;
        this.recorder.stop();
      }
    } catch {
      /* ignore */
    }
    this.chunks = [];
    this.cleanupAudioGraph();
    this.resolveStop?.(null);
  }

  private resolveStop: ((blob: Blob | null) => void) | null = null;

  private cleanupAudioGraph(): void {
    for (const source of this.sources) {
      try {
        source.disconnect();
      } catch {
        /* ignore */
      }
    }
    this.sources = [];
    if (this.destination) {
      stopMediaStream(this.destination.stream);
      this.destination = null;
    }
    if (this.audioContext) {
      const context = this.audioContext;
      this.audioContext = null;
      void context.close().catch(() => undefined);
    }
    this.recorder = null;
    this.started = false;
  }
}

/**
 * Soft Web Audio ringback tone for the scanner while waiting for the owner.
 * Uses a gentle pulsed sine wave — no audio file download needed.
 */
export class RingbackTone {
  private context: AudioContext | null = null;
  private oscillator: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private timer: number | null = null;

  start(): void {
    if (this.context || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const context = new AudioCtx();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = 440;
      gain.gain.value = 0.0001;
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();

      const pulse = () => {
        if (!this.context || !this.gain) return;
        const now = this.context.currentTime;
        const param = this.gain.gain;
        param.cancelScheduledValues(now);
        param.setValueAtTime(0.0001, now);
        param.exponentialRampToValueAtTime(0.035, now + 0.08);
        param.exponentialRampToValueAtTime(0.0001, now + 0.55);
      };

      pulse();
      this.timer = window.setInterval(pulse, 1800);
      this.context = context;
      this.oscillator = oscillator;
      this.gain = gain;
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
    } catch {
      /* Audio is best-effort; never block the call UI on ringback failures. */
    }
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    try {
      this.oscillator?.stop();
      this.oscillator?.disconnect();
      this.gain?.disconnect();
    } catch {
      /* ignore */
    }
    this.oscillator = null;
    this.gain = null;
    if (this.context) {
      const context = this.context;
      this.context = null;
      void context.close().catch(() => undefined);
    }
  }
}
