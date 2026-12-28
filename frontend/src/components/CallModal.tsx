import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Loader2,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneOff,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { CallIceServer } from '../lib/types';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { cn } from '../lib/cn';
import { formatCallTimer } from '../lib/format';
import {
  CALL_MAX_DURATION_SEC,
  CALL_RING_TIMEOUT_SEC,
  DEFAULT_CALL_ICE_SERVERS,
  DualStreamRecorder,
  RingbackTone,
  buildCallWebSocketUrl,
  createCallPeerConnection,
  stopMediaStream,
  type CallSignalMessage,
} from '../lib/webrtcCall';

export type CallRole = 'scanner' | 'owner';
type CallPhase = 'ringing' | 'incoming' | 'active' | 'unanswered' | 'ended';

export interface CallModalProps {
  open: boolean;
  role: CallRole;
  roomId: string;
  token: string;
  alertId: string;
  vehicleLabel: string;
  iceServers?: CallIceServer[];
  /** Optional override; defaults to the signed-in owner's preference. */
  autoRecordCalls?: boolean;
  onClose: () => void;
  onSendTextInstead?: () => void;
}

interface CallActions {
  accept: () => void;
  decline: () => void;
  cancel: () => void;
  end: () => void;
  toggleMute: () => void;
}

function asSignalMessage(value: unknown): CallSignalMessage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.type !== 'string') return null;
  return record as CallSignalMessage;
}

export function CallModal({
  open,
  role,
  roomId,
  token,
  alertId,
  vehicleLabel,
  iceServers,
  autoRecordCalls,
  onClose,
  onSendTextInstead,
}: CallModalProps) {
  const { user } = useAuth();
  const isScanner = role === 'scanner';
  const autoRecordEnabled =
    role === 'owner' && (autoRecordCalls ?? user?.autoRecordCalls ?? true);

  const [phase, setPhase] = useState<CallPhase>(isScanner ? 'ringing' : 'incoming');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [ringSecondsLeft, setRingSecondsLeft] = useState(CALL_RING_TIMEOUT_SEC);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);

  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const onCloseRef = useRef(onClose);
  const phaseRef = useRef<CallPhase>(isScanner ? 'ringing' : 'incoming');
  const iceServersRef = useRef(iceServers);
  const autoRecordRef = useRef(autoRecordEnabled);
  const actionsRef = useRef<CallActions | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsQueueRef = useRef<string[]>([]);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const mediaPromiseRef = useRef<Promise<MediaStream | null> | null>(null);
  const recorderRef = useRef<DualStreamRecorder | null>(null);
  const recordingStartedRef = useRef(false);
  const connectedAtRef = useRef<number | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    iceServersRef.current = iceServers;
  }, [iceServers]);

  useEffect(() => {
    autoRecordRef.current = autoRecordEnabled;
  }, [autoRecordEnabled]);

  useEffect(() => {
    const audio = remoteAudioRef.current;
    if (!audio) return;
    audio.srcObject = remoteStream;
    if (remoteStream) {
      void audio.play().catch(() => undefined);
    }
    return () => {
      audio.pause();
      audio.srcObject = null;
    };
  }, [remoteStream, open]);

  useEffect(() => {
    if (!open) return;

    let disposed = false;
    let finished = false;
    let mutedState = false;
    let ringback: RingbackTone | null = null;
    let countdownTimer: number | null = null;
    let callTimer: number | null = null;
    let closeTimer: number | null = null;
    let recorderStopPromise: Promise<void> | null = null;
    let recordingUploaded = false;

    const updatePhase = (next: CallPhase) => {
      phaseRef.current = next;
      if (!disposed) setPhase(next);
    };

    // Reset per-call state/refs.
    phaseRef.current = isScanner ? 'ringing' : 'incoming';
    setPhase(isScanner ? 'ringing' : 'incoming');
    setStatusMessage(null);
    setRingSecondsLeft(CALL_RING_TIMEOUT_SEC);
    setElapsedSeconds(0);
    setMuted(false);
    setIsRecording(false);
    setRemoteStream(null);
    wsQueueRef.current = [];
    localStreamRef.current = null;
    remoteStreamRef.current = null;
    pcRef.current = null;
    pendingCandidatesRef.current = [];
    mediaPromiseRef.current = null;
    recorderRef.current = null;
    recordingStartedRef.current = false;
    connectedAtRef.current = null;

    const sendSignal = (message: Record<string, unknown>) => {
      const payload = JSON.stringify(message);
      const ws = wsRef.current;
      if (!ws) return;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(payload);
        } catch {
          /* ignore send errors while closing */
        }
      } else if (ws.readyState === WebSocket.CONNECTING) {
        wsQueueRef.current.push(payload);
      }
    };

    const stopRingbackTone = () => {
      if (ringback) {
        ringback.stop();
        ringback = null;
      }
    };

    const stopCountdown = () => {
      if (countdownTimer !== null) {
        window.clearInterval(countdownTimer);
        countdownTimer = null;
      }
    };

    const stopCallTimer = () => {
      if (callTimer !== null) {
        window.clearInterval(callTimer);
        callTimer = null;
      }
    };

    const closeSocket = () => {
      const ws = wsRef.current;
      wsRef.current = null;
      wsQueueRef.current = [];
      if (!ws) return;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1000, 'call-ended');
        }
      } catch {
        /* ignore */
      }
    };

    /** Sends any queued signal (including a final payload) before closing the socket. */
    const sendFinalAndClose = (finalMessage?: Record<string, unknown>) => {
      const ws = wsRef.current;
      wsRef.current = null;
      if (!ws) {
        wsQueueRef.current = [];
        return;
      }
      const pending = wsQueueRef.current;
      wsQueueRef.current = [];
      if (finalMessage) pending.push(JSON.stringify(finalMessage));
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.onopen = null;

      if (ws.readyState === WebSocket.OPEN) {
        for (const payload of pending) {
          try {
            ws.send(payload);
          } catch {
            /* ignore */
          }
        }
        try {
          ws.close(1000, 'call-ended');
        } catch {
          /* ignore */
        }
      } else if (ws.readyState === WebSocket.CONNECTING) {
        ws.onopen = () => {
          for (const payload of pending) {
            try {
              ws.send(payload);
            } catch {
              /* ignore */
            }
          }
          try {
            ws.close(1000, 'call-ended');
          } catch {
            /* ignore */
          }
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {
            /* ignore */
          }
        };
      }
    };

    const stopLocalAndPeer = () => {
      stopMediaStream(localStreamRef.current);
      localStreamRef.current = null;
      mediaPromiseRef.current = null;
      pendingCandidatesRef.current = [];
      const pc = pcRef.current;
      pcRef.current = null;
      if (pc) {
        pc.onicecandidate = null;
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        try {
          pc.close();
        } catch {
          /* ignore */
        }
      }
      stopMediaStream(remoteStreamRef.current);
      remoteStreamRef.current = null;
      if (!disposed) setRemoteStream(null);
    };

    const stopRecorderAndUpload = (): Promise<void> => {
      if (recorderStopPromise) return recorderStopPromise;
      const rec = recorderRef.current;
      if (!rec) return Promise.resolve();
      recorderRef.current = null;
      recordingStartedRef.current = false;
      const wasRecording = rec.isRecording;
      const startedAt = connectedAtRef.current;
      if (wasRecording) {
        sendSignal({ type: 'recording-state', recording: false });
      }
      recorderStopPromise = (async () => {
        try {
          const blob = await rec.stop();
          if (!disposed) setIsRecording(false);
          if (blob && blob.size > 0 && !recordingUploaded) {
            recordingUploaded = true;
            const duration = startedAt
              ? Math.min(
                  CALL_MAX_DURATION_SEC,
                  Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
                )
              : 0;
            try {
              await api.uploadCallRecording(alertId, blob, duration);
            } catch {
              /* Upload failure must never block closing the call UI. */
            }
          }
        } catch {
          if (!disposed) setIsRecording(false);
        }
      })();
      return recorderStopPromise;
    };

    const maybeStartRecording = () => {
      if (disposed) return;
      if (role !== 'owner' || !autoRecordRef.current) return;
      if (phaseRef.current !== 'active') return;
      if (recordingStartedRef.current || recorderRef.current) return;
      const local = localStreamRef.current;
      const remote = remoteStreamRef.current;
      if (!local || !remote) return;

      const rec = new DualStreamRecorder({
        localStream: local,
        remoteStream: remote,
        onError: () => {
          /* Recording is best-effort and must not interrupt audio. */
        },
      });
      if (!rec.start()) {
        rec.dispose();
        return;
      }
      recorderRef.current = rec;
      recordingStartedRef.current = true;
      setIsRecording(true);
      sendSignal({ type: 'recording-state', recording: true });
    };

    const ensurePeerConnection = (): RTCPeerConnection | null => {
      if (pcRef.current) return pcRef.current;
      const local = localStreamRef.current;
      if (!local) return null;
      const configuredIce = iceServersRef.current;
      const servers =
        configuredIce && configuredIce.length > 0 ? configuredIce : DEFAULT_CALL_ICE_SERVERS;
      const pc = createCallPeerConnection(servers, local, {
        onIceCandidate: (candidate) => {
          if (disposed) return;
          sendSignal({ type: 'ice-candidate', candidate });
        },
        onRemoteStream: (stream) => {
          if (disposed) return;
          remoteStreamRef.current = stream;
          setRemoteStream(stream);
          maybeStartRecording();
        },
        onConnectionStateChange: (state) => {
          if (disposed || finished) return;
          if (state === 'failed') {
            finishEnded('Connection lost. Call ended.');
          }
        },
      });
      pcRef.current = pc;
      return pc;
    };

function describeCallMicError(error: unknown): string {
  const err = error as { name?: string; message?: string } | null;
  const name = typeof err?.name === 'string' ? err.name : '';
  const message = typeof err?.message === 'string' ? err.message.trim() : '';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission blocked. Tap the sliders/lock icon next to the URL → Permissions → Microphone → Allow, then try again.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is currently busy in another app. Close any recording/call app and try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'SecurityError') {
    return 'Microphone access requires HTTPS in a full browser (Chrome or Safari).';
  }
  if (message) {
    return `Could not start call audio (${name || 'error'}: ${message})`;
  }
  return 'Could not access the microphone for this call.';
}

function getLocalStreamFromBrowser(): Promise<MediaStream> {
  return navigator.mediaDevices
    .getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    })
    .catch((err: unknown) => {
      const name = (err as { name?: string } | null)?.name;
      // Some Android phones reject advanced audio processing constraints.
      if (name === 'OverconstrainedError' || name === 'TypeError' || name === 'ConstraintNotSatisfiedError') {
        return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      }
      throw err;
    });
}

    const getLocalStream = (): Promise<MediaStream | null> => {
      if (localStreamRef.current) return Promise.resolve(localStreamRef.current);
      if (mediaPromiseRef.current) return mediaPromiseRef.current;
      if (!navigator.mediaDevices?.getUserMedia) {
        return Promise.reject(new Error('Microphone calls are not supported in this browser.'));
      }
      mediaPromiseRef.current = getLocalStreamFromBrowser()
        .then((stream) => {
          if (disposed) {
            stopMediaStream(stream);
            return null;
          }
          localStreamRef.current = stream;
          maybeStartRecording();
          return stream;
        })
        .catch((error: unknown) => {
          mediaPromiseRef.current = null;
          throw error;
        });
      return mediaPromiseRef.current;
    };

    const flushPendingCandidates = async () => {
      const pc = pcRef.current;
      if (!pc || !pc.remoteDescription) return;
      const pending = pendingCandidatesRef.current;
      pendingCandidatesRef.current = [];
      for (const candidate of pending) {
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          /* ignore invalid candidate */
        }
      }
    };

    const addRemoteCandidate = async (candidate: RTCIceCandidateInit) => {
      const pc = pcRef.current;
      if (pc && pc.remoteDescription) {
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          /* ignore invalid candidate */
        }
      } else {
        pendingCandidatesRef.current.push(candidate);
      }
    };

    const startCallTimer = () => {
      stopCallTimer();
      callTimer = window.setInterval(() => {
        const startedAt = connectedAtRef.current;
        if (!startedAt) return;
        const seconds = Math.floor((Date.now() - startedAt) / 1000);
        setElapsedSeconds(Math.min(Math.max(0, seconds), CALL_MAX_DURATION_SEC));
      }, 500);
    };

    const finishEnded = (message: string) => {
      if (disposed || finished) return;
      finished = true;
      stopRingbackTone();
      stopCountdown();
      stopCallTimer();
      sendSignal({ type: 'call-ended' });
      void stopRecorderAndUpload();
      stopLocalAndPeer();
      sendFinalAndClose();
      updatePhase('ended');
      setStatusMessage(message);
    };

    const handleRemoteEnd = (reason: string) => {
      if (disposed || finished) return;
      finished = true;
      stopRingbackTone();
      stopCountdown();
      stopCallTimer();
      void stopRecorderAndUpload();
      stopLocalAndPeer();
      closeSocket();
      updatePhase('ended');
      setStatusMessage(
        reason === 'time_limit'
          ? 'Call ended — 2-minute limit reached.'
          : 'Call ended.',
      );
    };

    const handleUnanswered = () => {
      if (disposed || finished) return;
      finished = true;
      stopRingbackTone();
      stopCountdown();
      stopCallTimer();
      void stopRecorderAndUpload();
      stopLocalAndPeer();
      closeSocket();
      updatePhase('unanswered');
    };

    const handleOffer = (message: CallSignalMessage) => {
      if (role !== 'owner' || disposed || finished) return;
      const rawSdp = message.sdp;
      let sdp: string | null = null;
      if (typeof rawSdp === 'string') sdp = rawSdp;
      else if (rawSdp && typeof rawSdp === 'object') {
        const candidate = (rawSdp as { sdp?: unknown }).sdp;
        if (typeof candidate === 'string') sdp = candidate;
      }
      if (!sdp) return;

      void (async () => {
        try {
          const local = await getLocalStream();
          if (!local || disposed || finished) return;
          const pc = ensurePeerConnection();
          if (!pc) return;
          await pc.setRemoteDescription({ type: 'offer', sdp });
          await flushPendingCandidates();
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          const localSdp = pc.localDescription?.sdp ?? answer.sdp;
          if (localSdp) {
            sendSignal({ type: 'answer', sdp: { type: 'answer', sdp: localSdp } });
          }
          maybeStartRecording();
        } catch {
          if (!disposed && !finished) {
            finishEnded('Could not connect the call.');
          }
        }
      })();
    };

    const handleAnswer = (message: CallSignalMessage) => {
      if (role !== 'scanner' || disposed || finished) return;
      const rawSdp = message.sdp;
      let sdp: string | null = null;
      if (typeof rawSdp === 'string') sdp = rawSdp;
      else if (rawSdp && typeof rawSdp === 'object') {
        const candidate = (rawSdp as { sdp?: unknown }).sdp;
        if (typeof candidate === 'string') sdp = candidate;
      }
      if (!sdp) return;
      void (async () => {
        try {
          const pc = pcRef.current;
          if (!pc) return;
          await pc.setRemoteDescription({ type: 'answer', sdp });
          await flushPendingCandidates();
        } catch {
          if (!disposed && !finished) {
            finishEnded('Could not connect the call.');
          }
        }
      })();
    };

    const handleSignal = (message: CallSignalMessage) => {
      switch (message.type) {
        case 'owner-accepted': {
          if (role !== 'scanner' || phaseRef.current !== 'ringing') return;
          stopRingbackTone();
          stopCountdown();
          connectedAtRef.current = Date.now();
          setElapsedSeconds(0);
          updatePhase('active');
          startCallTimer();
          void (async () => {
            try {
              const local = await getLocalStream();
              if (!local || disposed || finished) return;
              const pc = ensurePeerConnection();
              if (!pc) return;
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              const localSdp = pc.localDescription?.sdp ?? offer.sdp;
              if (localSdp) {
                sendSignal({ type: 'offer', sdp: { type: 'offer', sdp: localSdp } });
              }
            } catch (err: unknown) {
              if (!disposed && !finished) {
                finishEnded(describeCallMicError(err));
              }
            }
          })();
          return;
        }
        case 'call-declined': {
          if (role === 'scanner' && phaseRef.current === 'ringing') {
            handleUnanswered();
          }
          return;
        }
        case 'call-missed': {
          if (role === 'scanner' && phaseRef.current === 'ringing') {
            handleUnanswered();
          } else if (role === 'owner' && phaseRef.current === 'incoming') {
            finished = true;
            stopRingbackTone();
            stopCountdown();
            stopCallTimer();
            stopLocalAndPeer();
            closeSocket();
            updatePhase('ended');
            setStatusMessage('Missed call.');
          }
          return;
        }
        case 'call-ended': {
          const reason = typeof message.reason === 'string' ? message.reason : '';
          handleRemoteEnd(reason);
          return;
        }
        case 'offer': {
          handleOffer(message);
          return;
        }
        case 'answer': {
          handleAnswer(message);
          return;
        }
        case 'ice-candidate': {
          const candidate = message.candidate;
          if (candidate && typeof candidate === 'object') {
            void addRemoteCandidate(candidate as RTCIceCandidateInit);
          }
          return;
        }
        case 'recording-state': {
          if (role === 'scanner') {
            setIsRecording(Boolean(message.recording));
          }
          return;
        }
        default:
          return;
      }
    };

    const acceptCall = () => {
      if (disposed || finished) return;
      if (role !== 'owner' || phaseRef.current !== 'incoming') return;
      connectedAtRef.current = Date.now();
      setElapsedSeconds(0);
      updatePhase('active');
      startCallTimer();
      sendSignal({ type: 'owner-accepted' });
      void (async () => {
        try {
          const local = await getLocalStream();
          if (!local || disposed || finished) return;
          ensurePeerConnection();
          maybeStartRecording();
        } catch (err: unknown) {
          if (!disposed && !finished) {
            finishEnded(describeCallMicError(err));
          }
        }
      })();
    };

    const declineCall = () => {
      if (disposed || finished) return;
      if (role !== 'owner' || phaseRef.current !== 'incoming') return;
      finished = true;
      sendSignal({ type: 'call-declined' });
      stopRingbackTone();
      stopCountdown();
      stopCallTimer();
      stopLocalAndPeer();
      updatePhase('ended');
      setStatusMessage('Call declined.');
      // Keep the socket open briefly so the decline frame reaches the server.
      closeTimer = window.setTimeout(() => {
        closeSocket();
        onCloseRef.current();
      }, 450);
    };

    const cancelCall = () => {
      if (disposed) return;
      finished = true;
      stopRingbackTone();
      stopCountdown();
      stopCallTimer();
      void stopRecorderAndUpload();
      stopLocalAndPeer();
      sendFinalAndClose();
      onCloseRef.current();
    };

    const endCall = () => {
      if (disposed || finished) return;
      if (role === 'scanner' && phaseRef.current === 'ringing') {
        cancelCall();
        return;
      }
      if (phaseRef.current !== 'active') return;
      finishEnded('Call ended.');
    };

    const toggleMute = () => {
      if (disposed) return;
      mutedState = !mutedState;
      const local = localStreamRef.current;
      if (local) {
        for (const track of local.getAudioTracks()) {
          track.enabled = !mutedState;
        }
      }
      setMuted(mutedState);
    };

    actionsRef.current = {
      accept: acceptCall,
      decline: declineCall,
      cancel: cancelCall,
      end: endCall,
      toggleMute,
    };

    // Scanner: start ringback tone + 25s countdown.
    if (role === 'scanner') {
      ringback = new RingbackTone();
      ringback.start();
      let remaining = CALL_RING_TIMEOUT_SEC;
      setRingSecondsLeft(remaining);
      countdownTimer = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          stopCountdown();
          setRingSecondsLeft(0);
          if (phaseRef.current === 'ringing' && !finished) {
            handleUnanswered();
          }
          return;
        }
        if (!disposed) setRingSecondsLeft(remaining);
      }, 1000);
    }

    // Connect signaling socket for both roles.
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(buildCallWebSocketUrl(roomId, token));
    } catch {
      ws = null;
    }
    wsRef.current = ws;

    if (ws) {
      ws.onopen = () => {
        if (disposed) return;
        const queue = wsQueueRef.current;
        wsQueueRef.current = [];
        for (const payload of queue) {
          try {
            ws.send(payload);
          } catch {
            /* ignore */
          }
        }
      };
      ws.onmessage = (event) => {
        if (disposed) return;
        try {
          const parsed = JSON.parse(String(event.data)) as unknown;
          const message = asSignalMessage(parsed);
          if (message) handleSignal(message);
        } catch {
          /* ignore malformed signaling frames */
        }
      };
      ws.onerror = () => {
        /* handled on close */
      };
      ws.onclose = () => {
        if (disposed) return;
        if (wsRef.current === ws) wsRef.current = null;
        if (finished) return;
        const current = phaseRef.current;
        if (current === 'active') {
          handleRemoteEnd('peer_disconnected');
        } else if (current === 'incoming') {
          finished = true;
          stopRingbackTone();
          stopCountdown();
          stopCallTimer();
          stopLocalAndPeer();
          updatePhase('ended');
          setStatusMessage('This call is no longer available.');
        }
        // While ringing, keep the 25s countdown visible even if the room was a
        // muted-scanner dummy room or the socket dropped (never reveal muting).
      };
    } else if (role === 'owner') {
      finished = true;
      updatePhase('ended');
      setStatusMessage('This call is no longer available.');
    }

    return () => {
      if (disposed) return;
      disposed = true;
      if (closeTimer !== null) window.clearTimeout(closeTimer);
      stopRingbackTone();
      stopCountdown();
      stopCallTimer();
      void stopRecorderAndUpload();
      stopLocalAndPeer();
      const currentWs = wsRef.current;
      wsRef.current = null;
      wsQueueRef.current = [];
      if (currentWs) {
        currentWs.onopen = null;
        currentWs.onmessage = null;
        currentWs.onerror = null;
        currentWs.onclose = null;
        try {
          if (
            currentWs.readyState === WebSocket.OPEN ||
            currentWs.readyState === WebSocket.CONNECTING
          ) {
            currentWs.close(1000, 'call-ended');
          }
        } catch {
          /* ignore */
        }
      }
      actionsRef.current = null;
    };
  }, [open, role, roomId, token, alertId, isScanner]);

  if (!open) return null;

  const statusTitle =
    phase === 'ringing'
      ? 'Ringing Owner...'
      : phase === 'incoming'
        ? 'Incoming ParkPing Call'
        : phase === 'active'
          ? 'Connected'
          : phase === 'unanswered'
            ? 'No answer'
            : 'Call ended';

  const handleClose = () => onCloseRef.current();
  const handleSendText = () => {
    if (onSendTextInstead) onSendTextInstead();
    else onCloseRef.current();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[95] flex items-end justify-center overflow-y-auto bg-[#0B1F18]/65 p-0 backdrop-blur-[3px] sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="ParkPing private voice call"
    >
      <div className="relative w-full max-w-md overflow-hidden rounded-t-[32px] border border-[#14532d]/20 bg-[#f8f6f0] text-[#0B1F18] shadow-[0_34px_90px_-24px_rgba(11,31,24,0.7)] sm:rounded-[32px]">
        {/* Pine green header */}
        <div className="relative overflow-hidden bg-[#14532d] px-5 pb-7 pt-5 text-[#f8f6f0] sm:px-6">
          <div
            className="pointer-events-none absolute -right-10 -top-14 h-40 w-40 rounded-full bg-[#d9f27c]/20 blur-2xl"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -bottom-16 -left-10 h-36 w-36 rounded-full bg-[#d9f27c]/10 blur-2xl"
            aria-hidden="true"
          />

          <div className="relative flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-[#f8f6f0]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#d9f27c]" aria-hidden="true" />
              Private call
            </span>
            {(phase === 'ended' || phase === 'unanswered') && (
              <button
                type="button"
                onClick={handleClose}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-[#f8f6f0] transition hover:bg-white/20"
                aria-label="Close call dialog"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="relative mt-5 flex flex-col items-center text-center">
            <span className="relative flex h-20 w-20 items-center justify-center">
              {(phase === 'ringing' || phase === 'incoming') && (
                <>
                  <span
                    className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#d9f27c]/25"
                    aria-hidden="true"
                  />
                  <span
                    className="absolute inline-flex h-[88%] w-[88%] animate-pulse rounded-full border-2 border-[#d9f27c]/45"
                    aria-hidden="true"
                  />
                </>
              )}
              <span
                className={cn(
                  'relative flex h-16 w-16 items-center justify-center rounded-full shadow-lg',
                  phase === 'ended' || phase === 'unanswered'
                    ? 'bg-white/10 text-[#f8f6f0]/80'
                    : 'bg-[#d9f27c] text-[#14532d]',
                )}
              >
                {phase === 'ended' || phase === 'unanswered' ? (
                  <PhoneOff className="h-7 w-7" aria-hidden="true" />
                ) : (
                  <PhoneCall className="h-7 w-7" aria-hidden="true" />
                )}
              </span>
            </span>

            <p className="mt-4 font-display text-xl font-extrabold tracking-tight text-[#f8f6f0]">
              {statusTitle}
            </p>
            <p className="mt-1 text-xs font-medium text-[#f8f6f0]/75">
              {vehicleLabel || 'Your vehicle'}
            </p>
            {phase === 'active' && (
              <p className="mt-1 text-[11px] font-semibold text-[#d9f27c]">
                {remoteStream ? 'Encrypted audio connected' : 'Connecting audio…'}
              </p>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="px-5 py-5 sm:px-6 sm:py-6">
          <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

          {phase === 'ringing' && (
            <div className="space-y-4 text-center">
              <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-[#14532d]/15 bg-white px-4 py-2">
                <span
                  className="relative flex h-2.5 w-2.5"
                  aria-hidden="true"
                >
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#14532d]/40" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#14532d]" />
                </span>
                <span className="font-mono text-lg font-extrabold tabular-nums text-[#14532d]">
                  {ringSecondsLeft}s
                </span>
                <span className="text-[11px] font-medium text-[#4B6158]">left</span>
              </div>
              <p className="text-xs leading-5 text-[#4B6158]">
                Keep this screen open while the owner&apos;s phone rings. Your number and identity
                stay completely private.
              </p>
              <button
                type="button"
                onClick={() => actionsRef.current?.cancel()}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#b91c1c] px-5 text-sm font-bold text-white shadow-[0_12px_26px_-14px_rgba(185,28,28,0.85)] transition hover:bg-[#991b1b] active:scale-[0.98]"
              >
                <PhoneOff className="h-4 w-4" aria-hidden="true" />
                Cancel Call
              </button>
              <p className="flex items-center justify-center gap-1.5 text-[10px] font-medium text-[#4B6158]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#14532d]" aria-hidden="true" />
                Zero phone numbers shared · max 2 minutes
              </p>
            </div>
          )}

          {phase === 'incoming' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-[#14532d]/12 bg-white px-4 py-3 text-center">
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#4B6158]">
                  Someone is at your vehicle
                </p>
                <p className="mt-1 text-sm font-extrabold text-[#0B1F18]">
                  {vehicleLabel || 'Your vehicle'}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-[#4B6158]">
                  Answer to talk privately in the app. Calls may be recorded for safety and
                  auto-delete after 7 days.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => actionsRef.current?.decline()}
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-[#b91c1c]/20 bg-[#fee2e2] px-4 text-sm font-bold text-[#b91c1c] transition hover:bg-[#fecaca] active:scale-[0.98]"
                >
                  <PhoneOff className="h-4 w-4" aria-hidden="true" />
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() => actionsRef.current?.accept()}
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#14532d] px-4 text-sm font-bold text-[#f8f6f0] shadow-[0_12px_26px_-14px_rgba(20,83,45,0.9)] transition hover:bg-[#0f3d22] active:scale-[0.98]"
                >
                  <Phone className="h-4 w-4" aria-hidden="true" />
                  Accept
                </button>
              </div>
            </div>
          )}

          {phase === 'active' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-[#14532d]/12 bg-white px-4 py-4 text-center">
                <p className="font-mono text-2xl font-extrabold tabular-nums tracking-tight text-[#14532d]">
                  {formatCallTimer(elapsedSeconds)} / 02:00
                </p>
                <p className="mt-1 flex items-center justify-center gap-1.5 text-[11px] font-medium text-[#4B6158]">
                  {!remoteStream ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#14532d]" aria-hidden="true" />
                  ) : null}
                  {remoteStream ? 'Live private audio' : 'Connecting audio…'}
                </p>
              </div>

              {isRecording && (
                <div
                  role="status"
                  className="flex items-center justify-center gap-2 rounded-full border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700"
                >
                  <span className="relative flex h-2 w-2" aria-hidden="true">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-70" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-red-600" />
                  </span>
                  ● REC · Recorded for safety
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => actionsRef.current?.toggleMute()}
                  className={cn(
                    'inline-flex h-12 items-center justify-center gap-2 rounded-full border px-4 text-sm font-bold transition active:scale-[0.98]',
                    muted
                      ? 'border-[#14532d] bg-[#14532d] text-[#f8f6f0]'
                      : 'border-[#14532d]/20 bg-white text-[#14532d] hover:bg-[#d9f27c]/30',
                  )}
                  aria-pressed={muted}
                >
                  {muted ? (
                    <MicOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Mic className="h-4 w-4" aria-hidden="true" />
                  )}
                  {muted ? 'Unmute' : 'Mute'}
                </button>
                <button
                  type="button"
                  onClick={() => actionsRef.current?.end()}
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#b91c1c] px-4 text-sm font-bold text-white shadow-[0_12px_26px_-14px_rgba(185,28,28,0.85)] transition hover:bg-[#991b1b] active:scale-[0.98]"
                >
                  <PhoneOff className="h-4 w-4" aria-hidden="true" />
                  End Call
                </button>
              </div>
              <p className="flex items-center justify-center gap-1.5 text-[10px] font-medium text-[#4B6158]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#14532d]" aria-hidden="true" />
                Zero phone numbers shared · peer-to-peer audio · 2 min max
              </p>
            </div>
          )}

          {phase === 'unanswered' && (
            <div className="space-y-4 text-center">
              <p className="rounded-2xl border border-[#14532d]/12 bg-white px-4 py-4 text-sm font-bold leading-6 text-[#0B1F18]">
                Owner didn&apos;t answer — Send a Quick Text Alert instead
              </p>
              <p className="text-xs leading-5 text-[#4B6158]">
                A private text alert lands instantly in the owner&apos;s ParkPing inbox without
                sharing your phone number.
              </p>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleSendText}
                  className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#14532d] px-5 text-sm font-bold text-[#f8f6f0] transition hover:bg-[#0f3d22] active:scale-[0.98]"
                >
                  Send Quick Text Alert
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  className="inline-flex h-11 w-full items-center justify-center rounded-full border border-[#14532d]/15 bg-white px-5 text-sm font-bold text-[#14532d] transition hover:bg-[#d9f27c]/25"
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {phase === 'ended' && (
            <div className="space-y-4 text-center">
              <p className="rounded-2xl border border-[#14532d]/12 bg-white px-4 py-4 text-sm font-bold leading-6 text-[#0B1F18]">
                {statusMessage ?? (isScanner ? 'Call ended.' : 'Call ended.')}
              </p>
              {isScanner && !statusMessage?.includes('Microphone') ? (
                <button
                  type="button"
                  onClick={handleSendText}
                  className="inline-flex h-11 w-full items-center justify-center rounded-full border border-[#14532d]/15 bg-white px-5 text-xs font-bold text-[#14532d] transition hover:bg-[#d9f27c]/25"
                >
                  Send a Quick Text Alert instead
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleClose}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#14532d] px-5 text-sm font-bold text-[#f8f6f0] transition hover:bg-[#0f3d22] active:scale-[0.98]"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default CallModal;
