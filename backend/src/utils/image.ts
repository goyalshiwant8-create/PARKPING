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

/**
 * Validates image bytes, resizes to safe dimensions, converts to WebP,
 * and omits all EXIF/GPS/camera metadata by not calling withMetadata().
 */
export async function sanitizeAndSaveVehiclePhoto(
  buffer: Buffer,
  uploadDir: string
): Promise<{ filename: string; publicUrl: string }> {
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

  const vehiclesDir = path.join(uploadDir, 'vehicles');
  await fs.mkdir(vehiclesDir, { recursive: true });

  const filename = `${crypto.randomUUID()}.webp`;
  const targetPath = path.join(vehiclesDir, filename);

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

  await fs.writeFile(targetPath, sanitizedBuffer);

  return {
    filename,
    publicUrl: `/uploads/vehicles/${filename}`,
  };
}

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
