import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const ALLOWED_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'avif']);
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_PROOF_BYTES = 500 * 1024; // 500 KB
export const MAX_PROOF_DIMENSION = 1080;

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

export interface SanitizedProofPhoto {
  dataUrl: string;
  buffer: Buffer;
  mimeType: 'image/webp';
}

/**
 * Server-side anti-fake live camera proof sanitizer:
 * - rejects anything that is not a decodable image
 * - rotates according to EXIF orientation, then strips ALL EXIF/GPS metadata
 * - caps dimensions at 1080px and encodes to WebP
 * - guarantees output is <= 500 KB (never trusts the client's encoding)
 */
export async function sanitizeProofPhoto(buffer: Buffer): Promise<SanitizedProofPhoto> {
  if (!buffer || buffer.length === 0) {
    throw new InvalidImageError('Proof photo is empty');
  }
  if (buffer.length > MAX_PROOF_BYTES) {
    throw new InvalidImageError('Proof photo is too large');
  }

  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(buffer, { limitInputPixels: 40_000_000 }).metadata();
  } catch {
    throw new InvalidImageError('Proof must be a valid image (JPG, PNG, or WebP)');
  }

  if (!metadata.format || !ALLOWED_IMAGE_FORMATS.has(metadata.format)) {
    throw new InvalidImageError('Proof must be a valid image (JPG, PNG, or WebP)');
  }

  const encode = async (maxDimension: number, quality: number): Promise<Buffer> =>
    sharp(buffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({
        width: maxDimension,
        height: maxDimension,
        fit: 'inside',
        withoutEnlargement: true,
      })
      // Deliberately never calls withMetadata(): EXIF, GPS and camera tags are dropped.
      .webp({ quality })
      .toBuffer();

  let output: Buffer | null = null;
  for (const quality of [78, 70, 62, 54, 46, 38]) {
    const candidate = await encode(MAX_PROOF_DIMENSION, quality);
    output = candidate;
    if (candidate.length <= MAX_PROOF_BYTES) break;
  }

  if (!output || output.length > MAX_PROOF_BYTES) {
    for (const dimension of [900, 720, 540]) {
      const candidate = await encode(dimension, 40);
      output = candidate;
      if (candidate.length <= MAX_PROOF_BYTES) break;
    }
  }

  if (!output || output.length > MAX_PROOF_BYTES) {
    throw new InvalidImageError('Proof photo could not be compressed under 500 KB');
  }

  return {
    dataUrl: `data:image/webp;base64,${output.toString('base64')}`,
    buffer: output,
    mimeType: 'image/webp',
  };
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
