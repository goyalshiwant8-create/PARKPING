import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const ALLOWED_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'avif']);
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB

export class InvalidImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidImageError';
  }
}

export interface SanitizedVehiclePhoto {
  filename: string;
  dataUrl: string;
  buffer: Buffer;
}

/**
 * Validates image bytes, resizes to safe dimensions, converts to WebP,
 * and omits all EXIF/GPS/camera metadata by not calling withMetadata().
 *
 * The processed WebP is returned as a base64 data URI so it can be persisted
 * directly in PostgreSQL/SQLite and survive ephemeral-disk restarts.
 */
export async function sanitizeVehiclePhoto(buffer: Buffer): Promise<SanitizedVehiclePhoto> {
  if (!buffer || buffer.length === 0) {
    throw new InvalidImageError('Uploaded image file is empty');
  }
  if (buffer.length > MAX_PHOTO_BYTES) {
    throw new InvalidImageError('Image exceeds 5 MB limit');
  }

  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(buffer, { limitInputPixels: 40_000_000 }).metadata();
  } catch {
    throw new InvalidImageError('File is not a valid supported image (JPG, PNG, WebP)');
  }

  if (!metadata.format || !ALLOWED_IMAGE_FORMATS.has(metadata.format)) {
    throw new InvalidImageError('Only JPG, PNG, WebP, or HEIC/AVIF images are allowed');
  }

  // Rotate applies orientation before stripping EXIF metadata completely.
  const sanitizedBuffer = await sharp(buffer, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize({
      width: 1200,
      height: 1200,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 82 })
    .toBuffer();

  const filename = `${crypto.randomUUID()}.webp`;
  const dataUrl = `data:image/webp;base64,${sanitizedBuffer.toString('base64')}`;

  return { filename, dataUrl, buffer: sanitizedBuffer };
}

export function parseImageDataUrl(
  dataUrl: string
): { mimeType: string; buffer: Buffer } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  return {
    mimeType: match[1]!.toLowerCase(),
    buffer: Buffer.from(match[2]!, 'base64'),
  };
}

/** Deletes legacy on-disk photo files. DB-backed photos are removed with the row/column. */
export async function deleteVehiclePhotoFile(
  uploadDir: string,
  filename: string | null | undefined
): Promise<void> {
  if (!filename) return;
  const safeName = path.basename(filename);
  const fullPath = path.join(uploadDir, 'vehicles', safeName);
  try {
    await fs.unlink(fullPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }
}
