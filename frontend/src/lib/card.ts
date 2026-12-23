import { sanitizeFilename } from './format';

export interface StickerExportInput {
  vehicleLabel: string;
  publicTag: string;
  maskedPlate: string;
  qrSvg?: string | null;
  qrDataUrl?: string | null;
}

export function svgToDataUrl(svg: string): string {
  const trimmed = svg.trim();
  if (trimmed.startsWith('data:')) return trimmed;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not load the QR image.'));
    image.src = src;
  });
}

async function resolveQrImage(input: StickerExportInput): Promise<HTMLImageElement | null> {
  const sources: string[] = [];
  if (input.qrSvg) sources.push(svgToDataUrl(input.qrSvg));
  if (input.qrDataUrl) sources.push(input.qrDataUrl);

  for (const source of sources) {
    try {
      return await loadImage(source);
    } catch {
      /* try the next source */
    }
  }
  return null;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let result = text;
  while (result.length > 1 && ctx.measureText(`${result}…`).width > maxWidth) {
    result = result.slice(0, -1);
  }
  return `${result.trimEnd()}…`;
}

function drawSpacedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  spacing: number,
): void {
  const characters = [...text];
  const widths = characters.map((character) => ctx.measureText(character).width);
  const total = widths.reduce((sum, width) => sum + width, 0) + spacing * Math.max(0, characters.length - 1);
  let x = centerX - total / 2;
  ctx.textAlign = 'left';
  characters.forEach((character, index) => {
    ctx.fillText(character, x, y);
    x += widths[index] + spacing;
  });
  ctx.textAlign = 'center';
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Renders a 2160 x 2880 (3:4) PNG of the lamination-ready sticker card.
 * Uses the backend's vector QR SVG first, then falls back to its PNG data URL.
 */
export async function exportStickerPng(input: StickerExportInput): Promise<void> {
  const qrImage = await resolveQrImage(input);
  if (!qrImage) {
    throw new Error('The QR image is not ready yet. Please try again.');
  }

  try {
    await document.fonts.ready;
  } catch {
    /* Fonts are a nicety; the export still works with fallbacks. */
  }

  const width = 720;
  const height = 960;
  const scale = 3;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Your browser could not create the card image.');

  ctx.scale(scale, scale);
  ctx.fillStyle = '#F7F5EF';
  ctx.fillRect(0, 0, width, height);

  // Outer ink border + cream card.
  roundedRect(ctx, 3, 3, width - 6, height - 6, 44);
  ctx.fillStyle = '#F7F5EF';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#0B1F18';
  ctx.stroke();

  // Clip everything to the rounded card.
  ctx.save();
  roundedRect(ctx, 6, 6, width - 12, height - 12, 40);
  ctx.clip();

  // Header band.
  ctx.fillStyle = '#0E5A43';
  ctx.fillRect(6, 6, width - 12, 138);

  // Logo mark.
  roundedRect(ctx, 44, 38, 52, 52, 14);
  ctx.fillStyle = '#F7F5EF';
  ctx.fill();

  const drawFinder = (x: number, y: number) => {
    roundedRect(ctx, x, y, 12, 12, 3);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#0E5A43';
    ctx.stroke();
  };
  drawFinder(50, 44);
  drawFinder(72, 44);
  drawFinder(50, 66);

  ctx.beginPath();
  ctx.arc(78, 74, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#BBDD4E';
  ctx.fill();

  // Brand.
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#F7F5EF';
  ctx.font = '800 32px "Sora", "Plus Jakarta Sans", sans-serif';
  ctx.fillText('ParkPing', 110, 56);

  ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = 'rgba(247, 245, 239, 0.72)';
  ctx.fillText('PRIVATE PARKING QR', 110, 80);

  // Body.
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(14, 90, 67, 0.72)';
  ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
  drawSpacedText(ctx, 'WINDSHIELD STICKER', width / 2, 184, 4);

  ctx.fillStyle = '#0B1F18';
  ctx.font = '800 64px "Sora", "Plus Jakarta Sans", sans-serif';
  ctx.fillText('PARKING', width / 2, 258);
  ctx.fillText('ALERT?', width / 2, 324);

  ctx.fillStyle = '#4B6158';
  ctx.font = '500 19px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Scan the QR — no phone number shared.', width / 2, 366);

  // QR tile.
  const tileSize = 288;
  const tileX = (width - tileSize) / 2;
  const tileY = 402;

  ctx.save();
  ctx.shadowColor = 'rgba(11, 31, 24, 0.18)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 9;
  roundedRect(ctx, tileX, tileY, tileSize, tileSize, 22);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  roundedRect(ctx, tileX, tileY, tileSize, tileSize, 22);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(11, 31, 24, 0.12)';
  ctx.stroke();

  const qrInset = 18;
  const qrSize = tileSize - qrInset * 2;
  ctx.drawImage(qrImage, tileX + qrInset, tileY + qrInset, qrSize, qrSize);

  // Scan cue.
  ctx.fillStyle = '#0B1F18';
  ctx.font = '700 11px "Plus Jakarta Sans", sans-serif';
  drawSpacedText(ctx, 'SCAN WITH CAMERA', width / 2, 722, 3);

  // Perforation.
  ctx.strokeStyle = 'rgba(11, 31, 24, 0.22)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(48, 752);
  ctx.lineTo(width - 48, 752);
  ctx.stroke();
  ctx.setLineDash([]);

  // Vehicle identity.
  ctx.fillStyle = '#0B1F18';
  ctx.font = '700 26px "Sora", "Plus Jakarta Sans", sans-serif';
  ctx.fillText(fitText(ctx, input.vehicleLabel, width - 96), width / 2, 792);

  ctx.fillStyle = '#4B6158';
  ctx.font = '500 15px "IBM Plex Mono", ui-monospace, monospace';
  ctx.fillText(`${input.publicTag}  ·  ${input.maskedPlate}`, width / 2, 826);

  // Footer band.
  ctx.fillStyle = '#D9F27C';
  ctx.fillRect(6, 864, width - 12, 90);
  ctx.fillStyle = '#0B1F18';
  ctx.font = '700 15px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('No phone number. No email. Just a ping.', width / 2, 909);

  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/png');
  });
  if (!blob) throw new Error('Could not generate the PNG. Please try again.');

  triggerDownload(blob, `parkping-card-${sanitizeFilename(input.publicTag) || 'sticker'}.png`);
}

export function downloadQrSvg(qrSvg: string, publicTag: string): void {
  const blob = new Blob([qrSvg], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `parkping-qr-${sanitizeFilename(publicTag) || 'code'}.svg`);
}
