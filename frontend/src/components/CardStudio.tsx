import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Lock,
  Printer,
  RefreshCw,
  ScanLine,
} from 'lucide-react';
import type { OwnerVehicle, VehicleQrPayload } from '../lib/types';
import { api, errorMessage } from '../lib/api';
import { copyText } from '../lib/format';
import { downloadQrSvg, exportStickerPng, svgToDataUrl } from '../lib/card';
import { useToast } from '../context/ToastContext';
import { Button, LiveDot, Modal } from './ui';
import { Plate } from './brand';
import { StickerCard } from './StickerCard';

interface CardStudioProps {
  open: boolean;
  onClose: () => void;
  vehicle: OwnerVehicle | null;
}

export function CardStudio({ open, onClose, vehicle }: CardStudioProps) {
  const { toast } = useToast();
  const [qr, setQr] = useState<VehicleQrPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const vehicleId = vehicle?.id ?? null;
  const qrToken = vehicle?.qrToken ?? null;

  useEffect(() => {
    if (!open || !vehicleId) return;
    let cancelled = false;

    setLoading(true);
    setError(null);
    setQr(null);

    api
      .getVehicleQr(vehicleId, window.location.origin)
      .then((payload) => {
        if (!cancelled) setQr(payload);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err, 'Could not prepare this QR card.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, vehicleId, qrToken, attempt]);

  const qrSrc = useMemo(() => {
    if (!qr) return null;
    if (qr.qrSvg?.trim()) return svgToDataUrl(qr.qrSvg);
    return qr.qrDataUrl || null;
  }, [qr]);

  const handleDownload = useCallback(async () => {
    if (!vehicle || !qr) return;
    setDownloading(true);
    try {
      await exportStickerPng({
        vehicleLabel: vehicle.vehicleLabel,
        publicTag: vehicle.publicTag,
        maskedPlate: vehicle.maskedPlate,
        qrSvg: qr.qrSvg,
        qrDataUrl: qr.qrDataUrl,
      });
      toast('High-res PNG downloaded. Print it at 3.75 × 5 in.', 'success');
    } catch (err) {
      toast(errorMessage(err, 'Could not download the card.'), 'error');
    } finally {
      setDownloading(false);
    }
  }, [qr, toast, vehicle]);

  const handlePrint = useCallback(() => {
    if (!qr) return;
    window.setTimeout(() => window.print(), 120);
  }, [qr]);

  const handleCopyLink = useCallback(async () => {
    if (!qr) return;
    const copied = await copyText(qr.scanUrl);
    toast(copied ? 'Scan link copied.' : 'Could not copy the link.', copied ? 'success' : 'error');
  }, [qr, toast]);

  const handleDownloadSvg = useCallback(() => {
    if (!qr || !vehicle) return;
    downloadQrSvg(qr.qrSvg, vehicle.publicTag);
    toast('QR SVG downloaded.', 'success');
  }, [qr, toast, vehicle]);

  if (!vehicle) return null;

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="Lamination Card Studio"
        description="A print-ready windshield sticker with a live QR — and zero personal contact details."
        size="xl"
      >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
        <div className="relative flex min-h-[420px] flex-col items-center justify-center overflow-hidden rounded-3xl border border-ink/10 bg-cream-dark p-6">
          <div className="pointer-events-none absolute inset-0 grid-bg opacity-60" aria-hidden="true" />
          <div className="relative w-full max-w-[340px]">
            <StickerCard
              vehicleLabel={vehicle.vehicleLabel}
              publicTag={vehicle.publicTag}
              maskedPlate={vehicle.maskedPlate}
              qrSrc={qrSrc}
              loading={loading}
            />
          </div>
          <p className="relative mt-5 text-center text-[11px] font-medium text-ink-muted">
            Print size: <span className="font-semibold text-ink">3.75 × 5 inches</span> · laminate
            for rain and dust
          </p>
        </div>

        <div className="flex flex-col gap-5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-lg font-bold text-ink">{vehicle.vehicleLabel}</h3>
              {vehicle.isActive ? (
                <LiveDot label="Active" />
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-soft px-2 py-1 text-[10px] font-bold text-[#8A5B0A]">
                  Paused
                </span>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Plate value={vehicle.plateNumber} size="sm" />
              <span className="font-mono text-[11px] font-semibold text-pine">{vehicle.publicTag}</span>
            </div>
            <p className="mt-2 text-xs leading-5 text-ink-muted">
              Scanners only see the masked plate{' '}
              <span className="font-mono font-semibold text-ink">{vehicle.maskedPlate}</span>, the
              vehicle label and your chosen privacy settings.
            </p>
          </div>

          {!vehicle.isActive ? (
            <div className="flex gap-3 rounded-2xl border border-amber/30 bg-amber-soft p-3.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#8A5B0A]" aria-hidden="true" />
              <p className="text-xs leading-5 text-[#7A5009]">
                This QR is paused. Anyone scanning the printed card will see a paused message
                instead of the alert buttons.
              </p>
            </div>
          ) : null}

          {error ? (
            <div className="rounded-2xl border border-coral/20 bg-coral-soft p-4">
              <p className="text-xs font-semibold text-[#A83A24]">{error}</p>
              <Button
                variant="secondary"
                size="sm"
                className="mt-3"
                leftIcon={RefreshCw}
                onClick={() => setAttempt((value) => value + 1)}
              >
                Try again
              </Button>
            </div>
          ) : null}

          <div className="space-y-2.5">
            <Button
              fullWidth
              size="lg"
              leftIcon={Download}
              loading={downloading}
              disabled={!qr || loading}
              onClick={handleDownload}
            >
              Download high-res PNG
            </Button>
            <Button
              fullWidth
              variant="secondary"
              size="lg"
              leftIcon={Printer}
              disabled={!qr || loading}
              onClick={handlePrint}
            >
              Print / Save as PDF
            </Button>
            <div className="grid grid-cols-2 gap-2.5">
              <Button
                variant="outline"
                size="sm"
                leftIcon={Copy}
                disabled={!qr}
                onClick={handleCopyLink}
              >
                Copy link
              </Button>
              <Button
                variant="outline"
                size="sm"
                leftIcon={FileCode2}
                disabled={!qr}
                onClick={handleDownloadSvg}
              >
                QR SVG
              </Button>
            </div>
          </div>

          <div className="rounded-2xl border border-ink/10 bg-white p-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-ink-muted">
              Scan URL
            </p>
            <div className="mt-2 flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate rounded-lg bg-cream px-2.5 py-2 font-mono text-[10px] text-ink-soft">
                {qr?.scanUrl ?? 'Preparing…'}
              </p>
              {qr ? (
                <a
                  href={qr.scanUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg p-2 text-ink-muted transition hover:bg-ink/5 hover:text-ink"
                  aria-label="Open scan page in a new tab"
                >
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                </a>
              ) : null}
            </div>
            <p className="mt-2 text-[11px] leading-5 text-ink-muted">
              Test it on your own phone before printing. Regenerating the QR later invalidates this
              sticker.
            </p>
          </div>

          <div className="rounded-2xl border border-pine/10 bg-mint-50 p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-pine">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Private by design
            </p>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-5 text-ink-muted">
              <li className="flex gap-2">
                <ScanLine className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pine" aria-hidden="true" />
                No phone number, email, Telegram ID or owner name on the card.
              </li>
              <li className="flex gap-2">
                <ScanLine className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pine" aria-hidden="true" />
                Scanners need no app and no login.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </Modal>
      {open && qr && qrSrc
        ? createPortal(
            <div className="print-area">
              <StickerCard
                vehicleLabel={vehicle.vehicleLabel}
                publicTag={vehicle.publicTag}
                maskedPlate={vehicle.maskedPlate}
                qrSrc={qrSrc}
              />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
