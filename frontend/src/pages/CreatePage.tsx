import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, ImagePlus, QrCode, Trash2 } from 'lucide-react';
import type { VehicleType } from '../lib/types';
import { api, errorMessage } from '../lib/api';
import { formatPlateInput, previewMaskedPlate } from '../lib/format';
import { VEHICLE_TYPES } from '../lib/constants';
import { cn } from '../lib/cn';
import { usePageTitle } from '../lib/usePageTitle';
import { useToast } from '../context/ToastContext';
import { SiteHeader, vehicleIcon } from '../components/brand';
import { StickerCard } from '../components/StickerCard';
import { Button, Field, TextInput, Toggle, buttonClasses } from '../components/ui';

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export default function CreatePage() {
  usePageTitle('Generate QR · ParkPing');

  const { toast } = useToast();
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [plateNumber, setPlateNumber] = useState('');
  const [vehicleType, setVehicleType] = useState<VehicleType>('car');
  const [vehicleLabel, setVehicleLabel] = useState('');
  const [showOwnerFirstName, setShowOwnerFirstName] = useState(false);
  const [showFullPlate, setShowFullPlate] = useState(false);

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!photoPreview) return;
    return () => URL.revokeObjectURL(photoPreview);
  }, [photoPreview]);

  const handlePhotoPick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setPhotoError(null);
    if (!ALLOWED_PHOTO_TYPES.includes(file.type)) {
      setPhotoError('Use JPG, PNG or WebP.');
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError('Max file size is 5 MB.');
      return;
    }

    setPhotoFile(file);
    setPhotoPreview(URL.createObjectURL(file));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const plate = plateNumber.trim();
    const label = vehicleLabel.trim();
    if (plate.length < 4 || plate.length > 20) {
      setFormError('Enter a valid vehicle number (4–20 characters).');
      return;
    }
    if (label.length < 2 || label.length > 80) {
      setFormError('Enter a short vehicle label.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const response = await api.createVehicle(
        {
          plateNumber: plate,
          vehicleType,
          vehicleLabel: label,
          showOwnerFirstName,
          showFullPlate,
        },
        photoFile,
      );
      toast('QR generated!', 'success');
      navigate(`/dashboard?studio=${encodeURIComponent(response.vehicle.id)}&welcome=1`);
    } catch (error) {
      setFormError(errorMessage(error, 'Could not generate QR.'));
    } finally {
      setSubmitting(false);
    }
  };

  const displayPlate = plateNumber.trim()
    ? showFullPlate
      ? plateNumber.trim().toUpperCase()
      : previewMaskedPlate(plateNumber)
    : 'DL •••• 34';

  return (
    <div className="relative min-h-screen overflow-hidden bg-cream">
      <div
        className="pointer-events-none absolute inset-0 grid-bg opacity-35 [mask-image:linear-gradient(to_bottom,black,transparent_70%)]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -right-28 top-16 h-80 w-80 rounded-full bg-lime/25 blur-3xl"
        aria-hidden="true"
      />

      <SiteHeader
        showNav={false}
        actions={
          <Link to="/dashboard" className={buttonClasses('secondary', 'sm')}>
            Dashboard
          </Link>
        }
      />

      <main className="container-page relative grid items-start gap-8 py-10 lg:grid-cols-[1.12fr_0.88fr] lg:py-14">
        <form
          onSubmit={handleSubmit}
          noValidate
          className="animate-fade-up rounded-[2rem] border border-ink/10 bg-white/95 p-6 shadow-lift backdrop-blur sm:p-8"
        >
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-pine text-cream shadow-[0_10px_22px_-12px_rgba(14,90,67,0.85)]">
              <QrCode className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink">
                Generate your QR
              </h1>
              <p className="text-xs text-ink-muted">Vehicle details &amp; privacy.</p>
            </div>
          </div>

          <div className="mt-6 space-y-5">
            <div>
              <p className="mb-2 text-[13px] font-semibold text-ink">Vehicle type</p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {VEHICLE_TYPES.map((item) => {
                  const Icon = vehicleIcon(item.value);
                  const active = vehicleType === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setVehicleType(item.value)}
                      className={cn(
                        'flex flex-col items-center gap-1.5 rounded-2xl border px-2 py-3 text-xs font-semibold transition-all duration-200',
                        active
                          ? 'border-pine bg-mint-100/80 text-pine shadow-sm'
                          : 'border-ink/10 bg-cream/40 text-ink-muted hover:border-ink/20 hover:bg-white hover:text-ink',
                      )}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Number plate" htmlFor="plate-number">
                <TextInput
                  id="plate-number"
                  value={plateNumber}
                  onChange={(e) => setPlateNumber(formatPlateInput(e.target.value))}
                  placeholder="DL 01 AB 1234"
                  maxLength={20}
                  disabled={submitting}
                />
              </Field>

              <Field label="Label" htmlFor="vehicle-label">
                <TextInput
                  id="vehicle-label"
                  value={vehicleLabel}
                  onChange={(e) => setVehicleLabel(e.target.value)}
                  placeholder="White Swift"
                  maxLength={80}
                  disabled={submitting}
                />
              </Field>
            </div>

            <div>
              <p className="mb-2 text-[13px] font-semibold text-ink">
                Photo <span className="font-normal text-ink-muted">(optional)</span>
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={handlePhotoPick}
              />
              {photoPreview ? (
                <div className="flex items-center gap-3 rounded-2xl border border-ink/10 bg-cream/50 p-2.5">
                  <img
                    src={photoPreview}
                    alt="Vehicle preview"
                    className="h-14 w-14 rounded-xl object-cover shadow-sm"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setPhotoFile(null);
                      setPhotoPreview(null);
                      setPhotoError(null);
                    }}
                    className="ml-auto inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold text-coral transition hover:bg-coral-soft"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Remove
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-ink/20 bg-cream/40 px-4 py-3.5 text-xs font-semibold text-ink-muted transition hover:border-pine hover:bg-mint-50 hover:text-pine"
                >
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                  Upload vehicle photo
                </button>
              )}
              {photoError ? <p className="mt-1.5 text-xs text-coral">{photoError}</p> : null}
            </div>

            <div className="space-y-3 rounded-2xl border border-ink/10 bg-cream/50 p-4">
              <Toggle
                checked={showOwnerFirstName}
                onChange={setShowOwnerFirstName}
                label="Show first name"
              />
              <Toggle
                checked={showFullPlate}
                onChange={setShowFullPlate}
                label="Show full plate number"
              />
            </div>

            {formError ? (
              <div
                role="alert"
                className="rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-xs font-medium text-[#A83A24]"
              >
                {formError}
              </div>
            ) : null}

            <Button
              type="submit"
              fullWidth
              size="lg"
              loading={submitting}
              disabled={submitting}
              rightIcon={ArrowRight}
            >
              Generate QR
            </Button>
          </div>
        </form>

        <div className="relative mx-auto w-full max-w-[330px] animate-fade-in lg:sticky lg:top-24">
          <div
            className="pointer-events-none absolute -inset-6 rounded-full bg-lime/20 blur-3xl"
            aria-hidden="true"
          />
          <div className="relative rotate-[1.5deg] transition-transform duration-500 hover:rotate-0">
            <StickerCard
              vehicleLabel={vehicleLabel.trim() || 'Your Vehicle'}
              publicTag="#PP-LIVE"
              maskedPlate={displayPlate}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
