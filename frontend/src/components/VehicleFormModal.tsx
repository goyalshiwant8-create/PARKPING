import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Camera, ImagePlus, Lock, ShieldCheck, Trash2 } from 'lucide-react';
import type { OwnerVehicle, VehicleType } from '../lib/types';
import { api, assetUrl, errorMessage } from '../lib/api';
import { formatPlateInput, previewMaskedPlate } from '../lib/format';
import { VEHICLE_TYPES } from '../lib/constants';
import { cn } from '../lib/cn';
import { useToast } from '../context/ToastContext';
import { Button, Field, Modal, TextArea, TextInput, Toggle } from './ui';
import { Plate, PrivacyPill, vehicleIcon } from './brand';

interface VehicleFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  vehicle?: OwnerVehicle | null;
  onClose: () => void;
  onSaved: (vehicle: OwnerVehicle) => void;
}

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export function VehicleFormModal({
  open,
  mode,
  vehicle,
  onClose,
  onSaved,
}: VehicleFormModalProps) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [plateNumber, setPlateNumber] = useState('');
  const [vehicleType, setVehicleType] = useState<VehicleType>('car');
  const [vehicleLabel, setVehicleLabel] = useState('');
  const [showOwnerFirstName, setShowOwnerFirstName] = useState(false);
  const [showFullPlate, setShowFullPlate] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [pausedMessage, setPausedMessage] = useState('');

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    if (mode === 'edit' && vehicle) {
      setPlateNumber(vehicle.plateNumber);
      setVehicleType(vehicle.vehicleType);
      setVehicleLabel(vehicle.vehicleLabel);
      setShowOwnerFirstName(vehicle.showOwnerFirstName);
      setShowFullPlate(vehicle.showFullPlate);
      setIsActive(vehicle.isActive);
      setPausedMessage(vehicle.pausedMessage ?? '');
    } else {
      setPlateNumber('');
      setVehicleType('car');
      setVehicleLabel('');
      setShowOwnerFirstName(false);
      setShowFullPlate(false);
      setIsActive(true);
      setPausedMessage('');
    }

    setPhotoFile(null);
    setPhotoPreview(null);
    setRemovePhoto(false);
    setPhotoError(null);
    setFormError(null);
    setSaving(false);
  }, [open, mode, vehicle]);

  useEffect(() => {
    if (!photoPreview) return;
    return () => URL.revokeObjectURL(photoPreview);
  }, [photoPreview]);

  const currentPhoto = !removePhoto
    ? photoPreview ?? (vehicle?.photoUrl ? assetUrl(vehicle.photoUrl) : null)
    : null;
  const editing = mode === 'edit' && Boolean(vehicle);

  const handlePhotoPick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setPhotoError(null);
    if (!ALLOWED_PHOTO_TYPES.includes(file.type)) {
      setPhotoError('Use a JPG, PNG or WebP photo.');
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError('That photo is larger than 5 MB. Please choose a smaller one.');
      return;
    }

    setPhotoFile(file);
    setPhotoPreview(URL.createObjectURL(file));
    setRemovePhoto(false);
  };

  const handleRemovePhoto = () => {
    setPhotoFile(null);
    setPhotoPreview(null);
    setRemovePhoto(true);
    setPhotoError(null);
  };

  const validate = (): string | null => {
    const plate = plateNumber.trim();
    const label = vehicleLabel.trim();
    if (plate.length < 4 || plate.length > 20) {
      return 'Enter a vehicle number between 4 and 20 characters.';
    }
    if (label.length < 2 || label.length > 80) {
      return 'Give your vehicle a label between 2 and 80 characters.';
    }
    return null;
  };

  const handleSubmit = async () => {
    const validationError = validate();
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setSaving(true);
    setFormError(null);

    try {
      if (!editing) {
        const response = await api.createVehicle(
          {
            plateNumber: plateNumber.trim(),
            vehicleType,
            vehicleLabel: vehicleLabel.trim(),
            showOwnerFirstName,
            showFullPlate,
          },
          photoFile,
        );
        onSaved(response.vehicle);
        toast('Vehicle added. Your private QR is ready.', 'success');
        onClose();
        return;
      }

      if (!vehicle) return;

      let updated = (
        await api.updateVehicle(vehicle.id, {
          plateNumber: plateNumber.trim(),
          vehicleType,
          vehicleLabel: vehicleLabel.trim(),
          showOwnerFirstName,
          showFullPlate,
          isActive,
          pausedMessage: isActive ? null : pausedMessage.trim() || null,
        })
      ).vehicle;

      try {
        if (photoFile) {
          updated = (await api.uploadVehiclePhoto(vehicle.id, photoFile)).vehicle;
        } else if (removePhoto && vehicle.photoUrl) {
          updated = (await api.deleteVehiclePhoto(vehicle.id)).vehicle;
        }
      } catch (photoErr) {
        onSaved(updated);
        setFormError(
          `Details saved, but the photo change failed: ${errorMessage(photoErr, 'unknown error')}`,
        );
        setSaving(false);
        return;
      }

      onSaved(updated);
      toast('Vehicle details updated.', 'success');
      onClose();
    } catch (error) {
      setFormError(errorMessage(error, 'Could not save this vehicle.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit vehicle & privacy' : 'Add another vehicle'}
      description={
        editing
          ? 'Update the details, photo and what anonymous scanners are allowed to see.'
          : 'Every vehicle gets its own private QR, sticker card and alert inbox.'
      }
      size="lg"
      closeOnBackdrop={!saving}
      closeOnEscape={!saving}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="hidden items-center gap-1.5 text-[11px] font-medium text-ink-muted sm:flex">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            Phone and email are never public
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button loading={saving} onClick={handleSubmit}>
              {editing ? 'Save changes' : 'Add vehicle'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-6">
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="Vehicle number"
            htmlFor="vehicle-plate"
            hint="As printed on the plate. It can be masked publicly."
          >
            <TextInput
              id="vehicle-plate"
              value={plateNumber}
              onChange={(event) => setPlateNumber(formatPlateInput(event.target.value))}
              placeholder="DL 01 AB 1234"
              autoComplete="off"
              className="font-mono uppercase tracking-[0.12em]"
              maxLength={20}
            />
          </Field>
          <Field
            label="Vehicle label"
            htmlFor="vehicle-label"
            hint='Something you will recognise, e.g. "White Swift Dzire".'
          >
            <TextInput
              id="vehicle-label"
              value={vehicleLabel}
              onChange={(event) => setVehicleLabel(event.target.value)}
              placeholder="White Swift Dzire"
              maxLength={80}
            />
          </Field>
        </div>

        <Field label="Vehicle type">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {VEHICLE_TYPES.map((type) => {
              const Icon = vehicleIcon(type.value);
              const selected = vehicleType === type.value;
              return (
                <button
                  key={type.value}
                  type="button"
                  onClick={() => setVehicleType(type.value)}
                  aria-pressed={selected}
                  className={cn(
                    'flex flex-col items-center gap-1.5 rounded-2xl border px-2 py-3 text-center transition',
                    selected
                      ? 'border-pine bg-mint-100 text-pine shadow-sm'
                      : 'border-ink/10 bg-white text-ink-muted hover:border-ink/25 hover:text-ink',
                  )}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <span className="text-[11px] font-bold">{type.label}</span>
                </button>
              );
            })}
          </div>
        </Field>

        <div className="rounded-2xl border border-ink/10 bg-white p-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden rounded-xl bg-cream-dark sm:w-40">
              {currentPhoto ? (
                <img
                  src={assetUrl(currentPhoto)}
                  alt="Vehicle preview"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full min-h-[112px] flex-col items-center justify-center gap-1.5 p-3 text-center text-ink-muted">
                  <Camera className="h-5 w-5" aria-hidden="true" />
                  <span className="text-[10px] font-semibold">No photo yet</span>
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-ink">Vehicle photo</p>
              <p className="mt-1 text-xs leading-5 text-ink-muted">
                Optional. Scanners see this photo so they can confirm they have the right car.
                EXIF and GPS metadata are stripped automatically.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={handlePhotoPick}
                  aria-label="Upload vehicle photo"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={ImagePlus}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {currentPhoto ? 'Replace photo' : 'Choose photo'}
                </Button>
                {currentPhoto ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    leftIcon={Trash2}
                    onClick={handleRemovePhoto}
                    className="text-coral hover:bg-coral-soft"
                  >
                    Remove
                  </Button>
                ) : null}
              </div>
              {photoFile ? (
                <p className="mt-2 truncate text-[11px] font-medium text-pine">
                  New: {photoFile.name}
                  {editing ? ' · saves when you save changes' : ''}
                </p>
              ) : removePhoto && vehicle?.photoUrl ? (
                <p className="mt-2 text-[11px] font-medium text-coral">
                  Photo will be removed when you save.
                </p>
              ) : null}
              {photoError ? (
                <p className="mt-2 text-[11px] font-medium text-coral">{photoError}</p>
              ) : null}
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-ink/10 bg-white p-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-pine" aria-hidden="true" />
            <p className="text-[13px] font-bold text-ink">What scanners can see</p>
          </div>
          <div className="mt-4 space-y-4">
            <Toggle
              checked={showOwnerFirstName}
              onChange={setShowOwnerFirstName}
              label="Show my first name"
              description="Only your first name, never your full name, phone or email."
            />
            <div className="h-px bg-ink/[0.07]" />
            <Toggle
              checked={showFullPlate}
              onChange={setShowFullPlate}
              label="Show my full number plate"
              description={`Off keeps the plate masked as ${previewMaskedPlate(plateNumber || vehicle?.plateNumber || '')}.`}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl bg-cream px-3 py-2.5">
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-ink-muted">
              Public view
            </span>
            <Plate
              value={showFullPlate ? plateNumber || vehicle?.plateNumber || 'DL 01 AB 1234' : previewMaskedPlate(plateNumber || vehicle?.plateNumber || '')}
              size="sm"
              muted={!showFullPlate}
            />
            <PrivacyPill label={showOwnerFirstName ? 'First name shown' : 'Name hidden'} />
          </div>
        </div>

        {editing ? (
          <div className="rounded-2xl border border-ink/10 bg-white p-4">
            <Toggle
              checked={isActive}
              onChange={setIsActive}
              label="QR is active"
              description="Turn this off to show a friendly paused message instead of alert buttons."
            />
            {!isActive ? (
              <Field
                label="Paused message"
                htmlFor="paused-message"
                hint="Optional. Leave blank to use ParkPing's default paused message."
                className="mt-4"
              >
                <TextArea
                  id="paused-message"
                  value={pausedMessage}
                  onChange={(event) => setPausedMessage(event.target.value)}
                  placeholder="I'm out of town until Sunday — please call the building security desk."
                  maxLength={200}
                  rows={3}
                />
              </Field>
            ) : null}
          </div>
        ) : null}

        {formError ? (
          <div className="rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-sm font-medium text-[#A83A24]">
            {formError}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
