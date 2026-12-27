import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { Button } from './ui';

const MAX_PROOF_BYTES = 500 * 1024;
const MAX_PROOF_WIDTH = 1080;

type CameraStatus = 'idle' | 'starting' | 'live' | 'captured' | 'confirmed' | 'error';

interface LiveCameraCaptureProps {
  /** Receives the confirmed JPEG blob (<= 500 KB), or null when cleared/retaken. */
  onChange: (blob: Blob | null) => void;
  disabled?: boolean;
  autoStart?: boolean;
}

function cameraErrorMessage(error: unknown): string {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name)
      : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Camera permission was blocked. Tap the lock icon in your browser bar, allow Camera, then try again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No camera was found on this device. Open this page on a phone to take a live photo.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Your camera is busy in another app. Close that app and try again.';
    case 'SecurityError':
      return 'Live camera needs a secure HTTPS connection. Reopen ParkPing over HTTPS and try again.';
    case 'OverconstrainedError':
      return 'Could not start the rear camera. Tap Try camera again.';
    default:
      return 'Could not open the live camera. Check camera permission and try again.';
  }
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
  });
}

/** Encodes a captured frame as JPEG, staying at or under 500 KB. */
async function encodeProofWithinLimit(canvas: HTMLCanvasElement): Promise<Blob | null> {
  let candidate = await canvasToJpegBlob(canvas, 0.78);
  if (candidate && candidate.size <= MAX_PROOF_BYTES) return candidate;

  for (const quality of [0.68, 0.58, 0.48]) {
    const next = await canvasToJpegBlob(canvas, quality);
    if (next) candidate = next;
    if (next && next.size <= MAX_PROOF_BYTES) return next;
  }

  for (const factor of [0.75, 0.6, 0.45]) {
    const smaller = document.createElement('canvas');
    smaller.width = Math.max(1, Math.round(canvas.width * factor));
    smaller.height = Math.max(1, Math.round(canvas.height * factor));
    const context = smaller.getContext('2d');
    if (!context) break;
    context.drawImage(canvas, 0, 0, smaller.width, smaller.height);
    const next = await canvasToJpegBlob(smaller, 0.7);
    if (next) candidate = next;
    if (next && next.size <= MAX_PROOF_BYTES) return next;
  }

  return candidate && candidate.size <= MAX_PROOF_BYTES ? candidate : null;
}

export function LiveCameraCapture({
  onChange,
  disabled = false,
  autoStart = true,
}: LiveCameraCaptureProps) {
  const [status, setStatus] = useState<CameraStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const stopStream = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  }, []);

  const releasePreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
  }, []);

  const startCamera = useCallback(async () => {
    if (disabled) return;
    setError(null);
    releasePreview();
    setCapturedBlob(null);
    stopStream();

    if (
      typeof window !== 'undefined' &&
      !window.isSecureContext &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1'
    ) {
      setStatus('error');
      setError(
        'Live camera needs a secure HTTPS connection. Reopen ParkPing over HTTPS and try again.',
      );
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus('error');
      setError(
        'Live camera is not available in this browser. Open ParkPing in Chrome or Safari on your phone.',
      );
      return;
    }

    setStatus('starting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setStatus('error');
      setError(cameraErrorMessage(err));
      return;
    }

    if (!mountedRef.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    streamRef.current = stream;
    const video = videoRef.current;
    if (video) {
      video.srcObject = stream;
      try {
        await video.play();
      } catch {
        /* Muted inline video usually autoplays; controls still allow shutter. */
      }
    }
    if (mountedRef.current) setStatus('live');
  }, [disabled, releasePreview, stopStream]);

  useEffect(() => {
    mountedRef.current = true;
    if (autoStart) void startCamera();

    return () => {
      mountedRef.current = false;
      stopStream();
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
    // Start once on mount; retakes call startCamera explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCapture = async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      setError('Camera is still starting. Wait a moment and tap the shutter again.');
      return;
    }

    setError(null);
    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    // Cap the longest side at 1080px (portrait or landscape).
    const scale = Math.min(1, MAX_PROOF_WIDTH / Math.max(sourceWidth, sourceHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sourceWidth * scale));
    canvas.height = Math.max(1, Math.round(sourceHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) {
      setError('Could not capture a photo on this device. Please try again.');
      return;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Stop the camera immediately after grabbing the frame so the light turns off.
    stopStream();

    const blob = await encodeProofWithinLimit(canvas);
    if (!mountedRef.current) return;
    if (!blob) {
      setStatus('error');
      setError('Photo is still too large. Move closer to the vehicle and try again.');
      onChangeRef.current(null);
      return;
    }

    const url = URL.createObjectURL(blob);
    previewUrlRef.current = url;
    setCapturedBlob(blob);
    setPreviewUrl(url);
    setStatus('captured');
  };

  const handleUsePhoto = () => {
    if (!capturedBlob) return;
    onChangeRef.current(capturedBlob);
    setStatus('confirmed');
  };

  const handleRetake = () => {
    onChangeRef.current(null);
    void startCamera();
  };

  const isPreview = (status === 'captured' || status === 'confirmed') && Boolean(previewUrl);

  return (
    <div className="rounded-3xl border border-pine/15 bg-mint-50/70 p-2.5 sm:p-3">
      <div className="flex items-center gap-2 px-1 pb-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-white text-pine shadow-sm">
          <Camera className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-ink">Live camera proof</p>
          <p className="text-[10px] leading-4 text-ink-muted">
            In-app camera only. Photos stay private and auto-delete after 24h.
          </p>
        </div>
        {status === 'confirmed' ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-pine px-2 py-1 text-[10px] font-bold text-cream">
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            Photo ready
          </span>
        ) : null}
      </div>

      <div className="relative overflow-hidden rounded-2xl bg-ink">
        <div className="relative aspect-[4/3] w-full">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={cn(
              'h-full w-full object-cover transition-opacity',
              isPreview ? 'invisible' : 'visible',
              status === 'starting' && 'opacity-40',
            )}
          />
          {isPreview && previewUrl ? (
            <img
              src={previewUrl}
              alt="Live camera proof preview"
              className="absolute inset-0 h-full w-full bg-black object-contain"
            />
          ) : null}

          {status === 'starting' ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-ink/60 text-center text-cream">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
              <p className="text-[11px] font-semibold">Opening rear camera…</p>
            </div>
          ) : null}

          {status === 'live' ? (
            <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[10px] font-bold text-white backdrop-blur">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-lime" aria-hidden="true" />
              Live camera
            </span>
          ) : null}

          {status === 'error' ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-ink/92 p-4 text-center text-cream">
              <ShieldAlert className="h-6 w-6 text-amber-300" aria-hidden="true" />
              <p className="max-w-[280px] text-[11px] font-medium leading-5">{error}</p>
              <button
                type="button"
                disabled={disabled}
                onClick={() => void startCamera()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-lime px-4 py-2 text-[11px] font-bold text-ink transition hover:bg-lime-dark disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Try camera again
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {status === 'live' ? (
        <div className="mt-2.5 space-y-2 px-0.5">
          {error ? (
            <p className="rounded-xl bg-amber-soft px-3 py-2 text-[11px] font-medium leading-4 text-[#7A5009]">
              {error}
            </p>
          ) : null}
          <Button
            fullWidth
            size="md"
            leftIcon={Camera}
            disabled={disabled}
            onClick={() => void handleCapture()}
          >
            Take live photo
          </Button>
          <p className="text-center text-[10px] leading-4 text-ink-muted">
            Point at the parked vehicle, then tap the shutter. The camera turns off immediately.
          </p>
        </div>
      ) : null}

      {status === 'captured' ? (
        <div className="mt-2.5 grid grid-cols-2 gap-2 px-0.5">
          <Button
            variant="secondary"
            leftIcon={RefreshCw}
            disabled={disabled}
            onClick={handleRetake}
          >
            Retake
          </Button>
          <Button leftIcon={Check} disabled={disabled} onClick={handleUsePhoto}>
            Use Photo
          </Button>
        </div>
      ) : null}

      {status === 'confirmed' ? (
        <div className="mt-2.5 flex items-center justify-between gap-2 px-0.5">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-pine">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Live photo attached
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={handleRetake}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-ink/15 bg-white px-3 py-1.5 text-[11px] font-bold text-ink transition hover:border-ink/30 disabled:opacity-50"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            Retake
          </button>
        </div>
      ) : null}

      {status === 'idle' && !autoStart ? (
        <div className="mt-2.5">
          <Button fullWidth leftIcon={Camera} onClick={() => void startCamera()}>
            Open live camera
          </Button>
        </div>
      ) : null}
    </div>
  );
}
