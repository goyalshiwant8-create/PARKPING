import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  LocateFixed,
  MapPin,
  Navigation,
  Pause,
  Pencil,
  Play,
  QrCode,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { OwnerVehicle } from '../lib/types';
import { assetUrl } from '../lib/api';
import { VEHICLE_TYPE_LABEL } from '../lib/constants';
import { cn } from '../lib/cn';
import { timeAgo } from '../lib/format';
import { Badge, Button, Field, Modal, TextArea } from './ui';
import { Plate, PrivacyPill, vehicleIcon } from './brand';

interface VehicleCardProps {
  vehicle: OwnerVehicle;
  busy?: boolean;
  onStudio: () => void;
  onEdit: () => void;
  onToggleActive: () => void;
  onRegenerate: () => void;
  onDelete: () => void;
  onSaveSpot: (lat: number, lng: number, note: string | null) => Promise<boolean>;
  onClearSpot: () => Promise<boolean>;
}

function locationErrorMessage(error: GeolocationPositionError): string {
  switch (error.code) {
    case error.PERMISSION_DENIED:
      return 'Location permission was blocked. Allow location access in your browser, then tap Try again.';
    case error.POSITION_UNAVAILABLE:
      return 'Could not determine your location. Move near a window or step outside and tap Try again.';
    case error.TIMEOUT:
      return 'Getting your location timed out. Tap Try again to capture your parking spot.';
    default:
      return 'Could not read your current location. Tap Try again.';
  }
}

export function VehicleCard({
  vehicle,
  busy = false,
  onStudio,
  onEdit,
  onToggleActive,
  onRegenerate,
  onDelete,
  onSaveSpot,
  onClearSpot,
}: VehicleCardProps) {
  const Icon = vehicleIcon(vehicle.vehicleType);
  const [photoFailed, setPhotoFailed] = useState(false);

  const [spotModalOpen, setSpotModalOpen] = useState(false);
  const [spotLat, setSpotLat] = useState<number | null>(null);
  const [spotLng, setSpotLng] = useState<number | null>(null);
  const [spotAccuracy, setSpotAccuracy] = useState<number | null>(null);
  const [spotNote, setSpotNote] = useState('');
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [savingSpot, setSavingSpot] = useState(false);
  const [clearingSpot, setClearingSpot] = useState(false);
  const geoRequestRef = useRef(0);

  const savedSpot = vehicle.parkingSpot;
  const navigateUrl = savedSpot
    ? `https://www.google.com/maps/dir/?api=1&destination=${savedSpot.lat},${savedSpot.lng}&travelmode=walking`
    : '';

  useEffect(() => {
    setPhotoFailed(false);
  }, [vehicle.photoUrl]);

  useEffect(
    () => () => {
      geoRequestRef.current += 1;
    },
    []
  );

  const showPhoto = Boolean(vehicle.photoUrl) && !photoFailed;

  const requestOwnerLocation = () => {
    const requestId = geoRequestRef.current + 1;
    geoRequestRef.current = requestId;
    setLocating(true);
    setLocationError(null);
    setSpotLat(null);
    setSpotLng(null);
    setSpotAccuracy(null);

    if (!('geolocation' in navigator) || !navigator.geolocation) {
      setLocating(false);
      setLocationError(
        'Location is not available in this browser. Open ParkPing on your phone to save your spot.',
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (geoRequestRef.current !== requestId) return;
        setSpotLat(position.coords.latitude);
        setSpotLng(position.coords.longitude);
        setSpotAccuracy(position.coords.accuracy ?? null);
        setLocating(false);
      },
      (error) => {
        if (geoRequestRef.current !== requestId) return;
        setLocating(false);
        setLocationError(locationErrorMessage(error));
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };

  const openSpotModal = () => {
    setSpotNote('');
    setSpotModalOpen(true);
    requestOwnerLocation();
  };

  const closeSpotModal = () => {
    geoRequestRef.current += 1;
    setSpotModalOpen(false);
    setLocating(false);
    setLocationError(null);
    setSavingSpot(false);
  };

  const handleSaveSpot = async () => {
    if (spotLat === null || spotLng === null || savingSpot) return;
    setSavingSpot(true);
    const trimmedNote = spotNote.trim();
    const saved = await onSaveSpot(spotLat, spotLng, trimmedNote || null);
    setSavingSpot(false);
    if (saved) closeSpotModal();
  };

  const handleClearSpot = async () => {
    if (clearingSpot) return;
    setClearingSpot(true);
    await onClearSpot();
    setClearingSpot(false);
  };

  const mobileActionClass =
    'flex h-10 w-10 items-center justify-center rounded-xl border border-ink/10 bg-cream text-ink-muted transition hover:border-ink/20 hover:text-ink disabled:opacity-50';

  return (
    <article className="group flex flex-col overflow-hidden rounded-2xl border border-ink/10 bg-white shadow-card transition hover:border-ink/20 hover:shadow-lift sm:rounded-3xl">
      {/* Desktop / tablet cover photo */}
      <div className="relative hidden aspect-[16/10] overflow-hidden bg-gradient-to-br from-mint-100 via-cream to-sand sm:block">
        {showPhoto ? (
          <img
            src={assetUrl(vehicle.photoUrl)}
            alt={vehicle.vehicleLabel}
            className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
            onError={() => setPhotoFailed(true)}
          />
        ) : (
          <div className="relative flex h-full items-center justify-center overflow-hidden">
            <div className="absolute inset-0 dotted-bg opacity-40" aria-hidden="true" />
            <div className="relative flex flex-col items-center gap-2 text-pine/70">
              <Icon className="h-12 w-12" strokeWidth={1.4} aria-hidden="true" />
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-muted">
                {vehicle.photoUrl ? 'Photo unavailable' : 'Add a vehicle photo'}
              </span>
            </div>
          </div>
        )}

        <div className="absolute left-3 top-3 flex flex-wrap items-center gap-1.5">
          {vehicle.isActive ? (
            <Badge tone="success" dot>
              Active
            </Badge>
          ) : (
            <Badge tone="warning" dot>
              Paused
            </Badge>
          )}
          <Badge tone="neutral" className="bg-white/90 backdrop-blur">
            {VEHICLE_TYPE_LABEL[vehicle.vehicleType]}
          </Badge>
        </div>

        <div className="absolute bottom-3 right-3">
          <PrivacyPill label="Private QR" />
        </div>

        {busy ? (
          <div className="absolute inset-0 flex items-center justify-center bg-white/55 backdrop-blur-[1px]">
            <span className="flex items-center gap-2 rounded-full bg-white px-3 py-2 text-xs font-semibold text-pine shadow-card">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Updating…
            </span>
          </div>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col p-3 sm:p-5">
        {/* Mobile compact header */}
        <div className="flex items-center gap-2.5 sm:hidden">
          <div className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-mint-100 via-cream to-sand">
            {showPhoto ? (
              <img
                src={assetUrl(vehicle.photoUrl)}
                alt={vehicle.vehicleLabel}
                className="h-full w-full object-cover"
                onError={() => setPhotoFailed(true)}
              />
            ) : (
              <button
                type="button"
                onClick={onEdit}
                disabled={busy}
                className="flex h-full w-full flex-col items-center justify-center text-pine/75"
                aria-label={`Add a photo for ${vehicle.vehicleLabel}`}
              >
                <Icon className="h-5 w-5" strokeWidth={1.5} aria-hidden="true" />
                <Camera className="mt-0.5 h-3 w-3 text-ink-muted" aria-hidden="true" />
              </button>
            )}
            {busy ? (
              <span className="absolute inset-0 flex items-center justify-center bg-white/60">
                <Loader2 className="h-4 w-4 animate-spin text-pine" aria-hidden="true" />
              </span>
            ) : null}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h3 className="truncate font-display text-[15px] font-bold leading-tight text-ink">
                {vehicle.vehicleLabel}
              </h3>
              <span
                className={cn(
                  'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold',
                  vehicle.isActive
                    ? 'border-pine/15 bg-mint-100 text-pine'
                    : 'border-amber/30 bg-amber-soft text-[#8A5B0A]',
                )}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                {vehicle.isActive ? 'Active' : 'Paused'}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Plate value={vehicle.plateNumber} size="sm" />
              <span className="rounded-full border border-pine/15 bg-mint-50 px-1.5 py-0.5 font-mono text-[9px] font-bold text-pine">
                {vehicle.publicTag}
              </span>
              <span className="rounded-full bg-cream px-1.5 py-0.5 text-[9px] font-semibold text-ink-muted">
                {VEHICLE_TYPE_LABEL[vehicle.vehicleType]}
              </span>
            </div>
          </div>
        </div>

        {/* Desktop / tablet header */}
        <div className="hidden items-start justify-between gap-3 sm:flex">
          <div className="min-w-0">
            <h3 className="truncate font-display text-lg font-bold leading-tight text-ink">
              {vehicle.vehicleLabel}
            </h3>
            <div className="mt-2">
              <Plate value={vehicle.plateNumber} size="sm" />
            </div>
          </div>
          <span className="shrink-0 rounded-full border border-pine/15 bg-mint-50 px-2 py-1 font-mono text-[10px] font-bold text-pine">
            {vehicle.publicTag}
          </span>
        </div>

        <div className="mt-2 flex flex-wrap gap-1 sm:mt-3 sm:gap-1.5">
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold sm:px-2 sm:py-1 sm:text-[10px]',
              vehicle.showFullPlate ? 'bg-sky-soft text-[#245E76]' : 'bg-cream text-ink-muted',
            )}
          >
            {vehicle.showFullPlate ? (
              <Eye className="h-2.5 w-2.5 sm:h-3 sm:w-3" aria-hidden="true" />
            ) : (
              <EyeOff className="h-2.5 w-2.5 sm:h-3 sm:w-3" aria-hidden="true" />
            )}
            {vehicle.showFullPlate ? 'Full plate public' : `Masked as ${vehicle.maskedPlate}`}
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold sm:px-2 sm:py-1 sm:text-[10px]',
              vehicle.showOwnerFirstName ? 'bg-sky-soft text-[#245E76]' : 'bg-cream text-ink-muted',
            )}
          >
            {vehicle.showOwnerFirstName ? (
              <Eye className="h-2.5 w-2.5 sm:h-3 sm:w-3" aria-hidden="true" />
            ) : (
              <EyeOff className="h-2.5 w-2.5 sm:h-3 sm:w-3" aria-hidden="true" />
            )}
            {vehicle.showOwnerFirstName ? 'First name public' : 'Name hidden'}
          </span>
        </div>

        {savedSpot ? (
          <div className="mt-2.5 rounded-2xl border border-pine/20 bg-pine px-2.5 py-2 text-cream shadow-sm sm:mt-3 sm:rounded-3xl sm:px-3 sm:py-2.5">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-white/10 text-lime">
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[11px] font-bold leading-4 text-cream sm:text-xs">
                  {savedSpot.note || 'Parking spot saved'}
                </p>
                <p className="text-[9px] font-medium leading-3.5 text-cream/70 sm:text-[10px]">
                  Saved {timeAgo(savedSpot.savedAt)} · visible only to you
                </p>
              </div>
            </div>
            <div className="mt-2 flex items-center gap-1.5">
              <a
                href={navigateUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-full bg-lime px-2.5 py-1.5 text-[10px] font-bold text-ink transition hover:bg-lime-dark sm:min-h-[36px] sm:text-[11px]"
              >
                <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                Navigate
              </a>
              <button
                type="button"
                onClick={() => void handleClearSpot()}
                disabled={busy || clearingSpot}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-full border border-cream/25 bg-white/10 px-2.5 py-1.5 text-[10px] font-bold text-cream transition hover:bg-white/15 disabled:opacity-50 sm:min-h-[36px] sm:text-[11px]"
                aria-label={`Clear saved parking spot for ${vehicle.vehicleLabel}`}
              >
                {clearingSpot ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Clear Spot
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={openSpotModal}
            disabled={busy}
            className="mt-2.5 inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-full border border-pine/20 bg-mint-50 px-3 py-1.5 text-[11px] font-bold text-pine transition hover:border-pine/35 hover:bg-mint-100 disabled:opacity-50 sm:mt-3 sm:min-h-[36px] sm:text-xs"
            aria-label={`Save parking spot for ${vehicle.vehicleLabel}`}
          >
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            Save Spot
          </button>
        )}

        {!vehicle.isActive && vehicle.pausedMessage ? (
          <p className="mt-2 line-clamp-2 rounded-xl bg-amber-soft px-2.5 py-1.5 text-[10px] leading-4 text-[#7A5009] sm:mt-3 sm:px-3 sm:py-2 sm:text-[11px] sm:leading-5">
            Paused message: “{vehicle.pausedMessage}”
          </p>
        ) : null}

        <div className="mt-2.5 flex-1 sm:mt-4" />

        {/* Mobile: primary QR actions in one tight row */}
        <div className="grid grid-cols-[minmax(0,1fr)_repeat(4,40px)] gap-1.5 sm:hidden">
          <button
            type="button"
            onClick={onStudio}
            disabled={busy}
            className="inline-flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-full bg-pine px-2 text-[11px] font-bold text-cream shadow-sm transition active:scale-[0.98] disabled:opacity-55"
            aria-label={`Open QR Card Studio for ${vehicle.vehicleLabel}`}
          >
            <QrCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">QR Studio</span>
          </button>
          <button
            type="button"
            onClick={onEdit}
            disabled={busy}
            className={mobileActionClass}
            aria-label={`Edit ${vehicle.vehicleLabel}`}
          >
            <Pencil className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onToggleActive}
            disabled={busy}
            className={mobileActionClass}
            aria-label={vehicle.isActive ? 'Pause QR' : 'Resume QR'}
          >
            {vehicle.isActive ? (
              <Pause className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Play className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={onRegenerate}
            disabled={busy}
            className={mobileActionClass}
            aria-label="Regenerate QR"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            disabled={busy}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-coral/15 bg-coral-soft/50 text-coral transition hover:border-coral/30 hover:bg-coral-soft disabled:opacity-50"
            aria-label={`Delete ${vehicle.vehicleLabel}`}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Desktop / tablet actions */}
        <div className="hidden sm:block">
          <Button
            fullWidth
            leftIcon={QrCode}
            onClick={onStudio}
            disabled={busy}
            className="mt-1"
          >
            QR Card Studio
          </Button>

          <div className="mt-2 grid grid-cols-4 gap-1.5">
            <button
              type="button"
              onClick={onEdit}
              disabled={busy}
              className="flex flex-col items-center gap-1 rounded-xl border border-ink/10 bg-cream px-1 py-2 text-[9px] font-bold text-ink-muted transition hover:border-ink/20 hover:text-ink disabled:opacity-50"
              aria-label={`Edit ${vehicle.vehicleLabel}`}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Edit
            </button>
            <button
              type="button"
              onClick={onToggleActive}
              disabled={busy}
              className="flex flex-col items-center gap-1 rounded-xl border border-ink/10 bg-cream px-1 py-2 text-[9px] font-bold text-ink-muted transition hover:border-ink/20 hover:text-ink disabled:opacity-50"
              aria-label={vehicle.isActive ? 'Pause QR' : 'Resume QR'}
            >
              {vehicle.isActive ? (
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {vehicle.isActive ? 'Pause' : 'Resume'}
            </button>
            <button
              type="button"
              onClick={onRegenerate}
              disabled={busy}
              className="flex flex-col items-center gap-1 rounded-xl border border-ink/10 bg-cream px-1 py-2 text-[9px] font-bold text-ink-muted transition hover:border-ink/20 hover:text-ink disabled:opacity-50"
              aria-label="Regenerate QR"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              New QR
            </button>
            <button
              type="button"
              onClick={onDelete}
              disabled={busy}
              className="flex flex-col items-center gap-1 rounded-xl border border-coral/15 bg-coral-soft/50 px-1 py-2 text-[9px] font-bold text-coral transition hover:border-coral/30 hover:bg-coral-soft disabled:opacity-50"
              aria-label={`Delete ${vehicle.vehicleLabel}`}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete
            </button>
          </div>

          {!vehicle.photoUrl ? (
            <button
              type="button"
              onClick={onEdit}
              className="mt-2 inline-flex items-center justify-center gap-1.5 text-[10px] font-semibold text-ink-muted transition hover:text-pine"
            >
              <Camera className="h-3 w-3" aria-hidden="true" />
              Add a photo so scanners can confirm the car
            </button>
          ) : null}
        </div>
      </div>

      <Modal
        open={spotModalOpen}
        onClose={closeSpotModal}
        title="Save parking spot"
        description="Used privately to check nearby GPS or ask scanners for a live photo. Scanners never see your coordinates or note."
        size="sm"
        closeOnBackdrop={!savingSpot}
        closeOnEscape={!savingSpot}
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={closeSpotModal} disabled={savingSpot}>
              Cancel
            </Button>
            <Button
              leftIcon={MapPin}
              loading={savingSpot}
              disabled={locating || spotLat === null || spotLng === null}
              onClick={() => void handleSaveSpot()}
            >
              Save parking spot
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="rounded-2xl border border-pine/15 bg-mint-50 p-3.5">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-pine shadow-sm">
                {locating ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : spotLat !== null && spotLng !== null ? (
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <LocateFixed className="h-4 w-4" aria-hidden="true" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-ink">
                  {locating
                    ? 'Getting your current location…'
                    : spotLat !== null && spotLng !== null
                      ? 'Current parking spot captured'
                      : 'Location not captured yet'}
                </p>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                  {locating
                    ? 'Allow location access and keep your phone near the parked vehicle.'
                    : spotLat !== null && spotLng !== null
                      ? `Accurate to about ${Math.max(1, Math.round(spotAccuracy ?? 10))}m. Scanners within 200m can verify nearby; others must send a live photo.`
                      : 'Allow location access to capture where your vehicle is parked right now.'}
                </p>
                {locationError ? (
                  <div className="mt-2">
                    <p className="text-[11px] font-medium leading-4 text-coral">{locationError}</p>
                    <button
                      type="button"
                      onClick={requestOwnerLocation}
                      disabled={locating}
                      className="mt-2 inline-flex min-h-[36px] items-center rounded-full border border-pine/20 bg-white px-3 py-1.5 text-[11px] font-bold text-pine transition hover:border-pine/35 disabled:opacity-50"
                    >
                      Try again
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          <Field
            label="Parking note"
            htmlFor="parking-spot-note"
            optional
            hint={`${spotNote.length}/120 characters`}
          >
            <TextArea
              id="parking-spot-note"
              value={spotNote}
              onChange={(event) => setSpotNote(event.target.value)}
              placeholder="e.g. Basement B2, Pillar 14"
              maxLength={120}
              rows={2}
              disabled={savingSpot}
            />
          </Field>
        </div>
      </Modal>
    </article>
  );
}
