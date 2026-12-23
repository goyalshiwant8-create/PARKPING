import { Loader2 } from 'lucide-react';
import { cn } from '../lib/cn';
import { Logo, QrPattern } from './brand';

interface StickerCardProps {
  vehicleLabel: string;
  publicTag: string;
  maskedPlate?: string | null;
  qrSrc?: string | null;
  loading?: boolean;
  className?: string;
}

/**
 * The exact 3:4 sticker artwork used in the card studio, onboarding preview and print.
 * When printed it fills a 3.75in x 5in page (see the print rules in index.css).
 */
export function StickerCard({
  vehicleLabel,
  publicTag,
  maskedPlate,
  qrSrc,
  loading = false,
  className,
}: StickerCardProps) {
  const label = vehicleLabel.trim() || 'My vehicle';
  const tag = publicTag.trim() || '#PP-PREVIEW';

  return (
    <div
      className={cn(
        'sticker-shadow relative flex aspect-[3/4] w-full flex-col overflow-hidden rounded-[26px] border-[3px] border-ink bg-cream text-ink',
        className,
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 bg-pine px-5 py-3.5">
        <Logo tone="dark" size="sm" to={null} />
        <span className="text-right text-[8px] font-bold uppercase leading-tight tracking-[0.16em] text-cream/65">
          Private
          <br />
          parking QR
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col items-center px-5 pt-4 text-center">
        <p className="text-[9px] font-bold uppercase tracking-[0.24em] text-pine/70">
          Windshield sticker
        </p>
        <h3 className="mt-2 font-display text-[26px] font-extrabold uppercase leading-[0.98] tracking-[-0.04em] text-ink sm:text-[28px]">
          Parking
          <br />
          Alert?
        </h3>
        <p className="mt-2 max-w-[220px] text-[10px] font-medium leading-[1.45] text-ink-muted sm:text-[11px]">
          Scan the QR — no phone number shared.
        </p>

        <div className="relative mt-3.5 rounded-2xl border border-ink/10 bg-white p-2.5 shadow-sm">
          {loading ? (
            <div className="flex h-28 w-28 items-center justify-center sm:h-32 sm:w-32">
              <Loader2 className="h-6 w-6 animate-spin text-pine" aria-hidden="true" />
            </div>
          ) : qrSrc ? (
            <img
              src={qrSrc}
              alt={`Parking QR for ${label}`}
              className="h-28 w-28 object-contain sm:h-32 sm:w-32"
            />
          ) : (
            <>
              <QrPattern seed={tag.length + 11} className="h-28 w-28 text-ink sm:h-32 sm:w-32" />
              <span className="absolute -right-2 -top-2 rounded-full border border-ink/10 bg-lime px-2 py-0.5 text-[7px] font-extrabold uppercase tracking-widest text-ink">
                Preview
              </span>
            </>
          )}
        </div>

        <p className="mt-2 text-[8px] font-extrabold uppercase tracking-[0.24em] text-ink/75">
          Scan with camera
        </p>

        <div className="mt-auto w-full border-t border-dashed border-ink/20 py-2.5">
          <p className="truncate px-1 font-display text-[13px] font-bold leading-tight text-ink">
            {label}
          </p>
          <div className="mt-1 flex items-center justify-center gap-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.08em] text-ink-muted">
            <span className="font-semibold text-pine">{tag}</span>
            {maskedPlate ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{maskedPlate}</span>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="shrink-0 bg-lime px-4 py-2.5 text-center text-[8.5px] font-extrabold uppercase tracking-[0.08em] text-ink">
        No phone number. No email. Just a ping.
      </div>
    </div>
  );
}
