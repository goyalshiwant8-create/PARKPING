import { useEffect, useState } from 'react';
import {
  Camera,
  Eye,
  EyeOff,
  Loader2,
  Pause,
  Pencil,
  Play,
  QrCode,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { OwnerVehicle } from '../lib/types';
import { assetUrl } from '../lib/api';
import { VEHICLE_TYPE_LABEL } from '../lib/constants';
import { cn } from '../lib/cn';
import { Badge, Button } from './ui';
import { Plate, PrivacyPill, vehicleIcon } from './brand';

interface VehicleCardProps {
  vehicle: OwnerVehicle;
  busy?: boolean;
  onStudio: () => void;
  onEdit: () => void;
  onToggleActive: () => void;
  onRegenerate: () => void;
  onDelete: () => void;
}

export function VehicleCard({
  vehicle,
  busy = false,
  onStudio,
  onEdit,
  onToggleActive,
  onRegenerate,
  onDelete,
}: VehicleCardProps) {
  const Icon = vehicleIcon(vehicle.vehicleType);
  const [photoFailed, setPhotoFailed] = useState(false);

  useEffect(() => {
    setPhotoFailed(false);
  }, [vehicle.photoUrl]);

  const showPhoto = Boolean(vehicle.photoUrl) && !photoFailed;

  return (
    <article className="group flex flex-col overflow-hidden rounded-3xl border border-ink/10 bg-white shadow-card transition hover:border-ink/20 hover:shadow-lift">
      <div className="relative aspect-[16/10] overflow-hidden bg-gradient-to-br from-mint-100 via-cream to-sand">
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

      <div className="flex flex-1 flex-col p-5">
        <div className="flex items-start justify-between gap-3">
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

        <div className="mt-3 flex flex-wrap gap-1.5">
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-semibold',
              vehicle.showFullPlate ? 'bg-sky-soft text-[#245E76]' : 'bg-cream text-ink-muted',
            )}
          >
            {vehicle.showFullPlate ? (
              <Eye className="h-3 w-3" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3 w-3" aria-hidden="true" />
            )}
            {vehicle.showFullPlate ? 'Full plate public' : `Masked as ${vehicle.maskedPlate}`}
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-semibold',
              vehicle.showOwnerFirstName ? 'bg-sky-soft text-[#245E76]' : 'bg-cream text-ink-muted',
            )}
          >
            {vehicle.showOwnerFirstName ? (
              <Eye className="h-3 w-3" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3 w-3" aria-hidden="true" />
            )}
            {vehicle.showOwnerFirstName ? 'First name public' : 'Name hidden'}
          </span>
        </div>

        {!vehicle.isActive && vehicle.pausedMessage ? (
          <p className="mt-3 line-clamp-2 rounded-xl bg-amber-soft px-3 py-2 text-[11px] leading-5 text-[#7A5009]">
            Paused message: “{vehicle.pausedMessage}”
          </p>
        ) : null}

        <div className="mt-4 flex-1" />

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
    </article>
  );
}
