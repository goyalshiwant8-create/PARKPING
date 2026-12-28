export const MAX_CALL_RECORDING_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_CALL_DURATION_SEC = 180;

export const ALLOWED_AUDIO_MIMES = [
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/mpeg',
] as const;

export type AllowedAudioMime = (typeof ALLOWED_AUDIO_MIMES)[number];

const ALLOWED_AUDIO_MIME_SET = new Set<string>(ALLOWED_AUDIO_MIMES);

/** Strips codec parameters (`audio/webm;codecs=opus` -> `audio/webm`) and lowercases. */
export function normalizeAudioMime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const [base] = raw.split(';');
  const normalized = base?.trim().toLowerCase() ?? '';
  return normalized || null;
}

export function isAllowedAudioMime(raw: string | null | undefined): raw is AllowedAudioMime {
  const base = normalizeAudioMime(raw);
  return base !== null && ALLOWED_AUDIO_MIME_SET.has(base);
}

export function buildRecordingDataUrl(mimeType: string, buffer: Buffer): string {
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

export interface ParsedAudioDataUrl {
  mimeType: string;
  buffer: Buffer;
}

export function parseAudioDataUrl(dataUrl: string | null | undefined): ParsedAudioDataUrl | null {
  if (!dataUrl) return null;
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!match) return null;
  const mimeType = normalizeAudioMime(match[1]);
  const base64 = match[2];
  if (!mimeType || !base64 || !ALLOWED_AUDIO_MIME_SET.has(mimeType)) return null;
  try {
    const buffer = Buffer.from(base64, 'base64');
    if (buffer.length === 0) return null;
    return { mimeType, buffer };
  } catch {
    return null;
  }
}

export function audioExtensionForMime(mimeType: string): string {
  switch (normalizeAudioMime(mimeType)) {
    case 'audio/webm':
      return 'webm';
    case 'audio/mp4':
      return 'm4a';
    case 'audio/ogg':
      return 'ogg';
    case 'audio/mpeg':
      return 'mp3';
    default:
      return 'webm';
  }
}
