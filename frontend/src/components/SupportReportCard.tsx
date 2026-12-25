import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ImagePlus,
  LifeBuoy,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { SupportCategory } from '../lib/api';
import { api, errorMessage, isApiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Button, Field, SelectInput, TextArea, TextInput } from './ui';

const SUPPORT_CATEGORY_OPTIONS: Array<{ value: SupportCategory; label: string }> = [
  { value: 'bug', label: 'Bug / Error' },
  { value: 'qr_issue', label: 'QR / Scan issue' },
  { value: 'notifications', label: 'Push / Telegram / Email' },
  { value: 'account', label: 'Account / Login' },
  { value: 'other', label: 'Other' },
];

const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const ALLOWED_SCREENSHOT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
]);

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SupportReportCard() {
  const { user } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [category, setCategory] = useState<SupportCategory>('bug');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    reportId: string;
    createdAt: string;
    hasScreenshot?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!screenshot) {
      setPreviewUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(screenshot);
    setPreviewUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [screenshot]);

  const handleFileChange = (file: File | null) => {
    if (!file) return;
    if (file.type && !ALLOWED_SCREENSHOT_TYPES.has(file.type.toLowerCase())) {
      setError('Please choose a valid image screenshot (JPG, PNG, WebP, or HEIC).');
      return;
    }
    if (file.size > MAX_SCREENSHOT_BYTES) {
      setError('Screenshot must be 5 MB or smaller.');
      return;
    }
    setError(null);
    setScreenshot(file);
  };

  const clearScreenshot = () => {
    setScreenshot(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSubmit = async () => {
    const trimmedSubject = subject.trim();
    const trimmedMessage = message.trim();

    if (trimmedSubject.length < 3) {
      setError('Please add a short subject (at least 3 characters).');
      return;
    }
    if (trimmedSubject.length > 100) {
      setError('Subject must be 100 characters or fewer.');
      return;
    }
    if (trimmedMessage.length < 10) {
      setError('Please describe the problem in at least 10 characters.');
      return;
    }
    if (trimmedMessage.length > 1500) {
      setError('Description must be 1500 characters or fewer.');
      return;
    }

    const pageUrl =
      typeof window !== 'undefined' ? window.location.href.slice(0, 300) : undefined;

    setSubmitting(true);
    setError(null);
    setReceipt(null);
    try {
      const response = await api.submitSupportReport({
        category,
        subject: trimmedSubject,
        message: trimmedMessage,
        ...(pageUrl ? { pageUrl } : {}),
        screenshot,
      });
      setReceipt({
        reportId: response.reportId,
        createdAt: response.createdAt,
        hasScreenshot: response.hasScreenshot,
      });
      setSubject('');
      setMessage('');
      setCategory('bug');
      clearScreenshot();
    } catch (err) {
      if (isApiError(err) && err.status === 429) {
        const waitSeconds = err.retryAfterSeconds;
        const waitMinutes = waitSeconds ? Math.max(1, Math.ceil(waitSeconds / 60)) : null;
        setError(
          waitMinutes
            ? `You have sent several reports recently. Please try again in about ${waitMinutes} minute${
                waitMinutes === 1 ? '' : 's'
              }.`
            : 'You have sent several reports recently. Please wait a bit before sending another one.',
        );
      } else {
        setError(errorMessage(err, 'Could not send your report. Please try again.'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!user) {
    return (
      <div className="rounded-3xl border border-ink/10 bg-white p-6 text-center shadow-card">
        <p className="text-sm font-medium text-ink-muted">
          Please log in to submit a problem report.
        </p>
      </div>
    );
  }

  const accountLabel =
    user.email || (user.phone.startsWith('email:') ? user.name : user.phone);

  return (
    <section className="mx-auto max-w-2xl rounded-2xl border border-ink/10 bg-white p-4 shadow-card sm:rounded-3xl sm:p-6">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-soft text-[#245E76]">
          <LifeBuoy className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-bold leading-tight text-ink sm:text-xl">
            Report a problem
          </h2>
          <p className="mt-0.5 text-xs leading-5 text-ink-muted">
            Found a bug or error? Attach a screenshot so we can see and fix it quickly.
          </p>
        </div>
      </div>

      {receipt ? (
        <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-pine/15 bg-mint-50 px-3.5 py-3">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-pine" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-ink">
              Report received — thank you!
              {receipt.hasScreenshot ? ' Screenshot attached.' : ''}
            </p>
            <p className="mt-0.5 break-all text-[11px] leading-5 text-ink-muted">
              Ticket ID:{' '}
              <code className="font-mono font-semibold text-pine">{receipt.reportId}</code>
            </p>
          </div>
        </div>
      ) : null}

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Category" htmlFor="support-category">
          <SelectInput
            id="support-category"
            value={category}
            onChange={(event) => {
              setCategory(event.target.value as SupportCategory);
              if (error) setError(null);
            }}
            disabled={submitting}
          >
            {SUPPORT_CATEGORY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </SelectInput>
        </Field>
        <Field label="Subject" htmlFor="support-subject">
          <TextInput
            id="support-subject"
            value={subject}
            onChange={(event) => {
              setSubject(event.target.value);
              if (error) setError(null);
            }}
            placeholder="Short summary of the error"
            maxLength={100}
            disabled={submitting}
          />
        </Field>
      </div>

      <Field
        className="mt-3"
        label={
          <>
            Description{' '}
            <span className="font-medium text-ink-muted">({message.length}/1500)</span>
          </>
        }
        htmlFor="support-message"
        hint="Tell us what you tapped and what went wrong."
      >
        <TextArea
          id="support-message"
          value={message}
          onChange={(event) => {
            setMessage(event.target.value);
            if (error) setError(null);
          }}
          placeholder="Describe the issue…"
          maxLength={1500}
          rows={4}
          disabled={submitting}
          className="min-h-[104px] bg-white"
        />
      </Field>

      {/* Optional screenshot attachment */}
      <div className="mt-3">
        <p className="mb-1.5 text-xs font-bold text-ink">
          Attach screenshot{' '}
          <span className="font-medium text-ink-muted">(Optional · JPG, PNG, WebP · max 5 MB)</span>
        </p>

        <input
          ref={fileInputRef}
          id="support-screenshot"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/avif"
          className="sr-only"
          disabled={submitting}
          onChange={(event) => handleFileChange(event.target.files?.[0] ?? null)}
        />

        {screenshot && previewUrl ? (
          <div className="flex items-center gap-3 rounded-2xl border border-pine/20 bg-mint-50 p-2.5">
            <img
              src={previewUrl}
              alt="Attached screenshot preview"
              className="h-16 w-16 shrink-0 rounded-xl border border-ink/10 bg-white object-cover"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-bold text-ink">{screenshot.name}</p>
              <p className="mt-0.5 text-[11px] font-medium text-ink-muted">
                {formatFileSize(screenshot.size)} · Ready to attach (EXIF stripped)
              </p>
            </div>
            <button
              type="button"
              onClick={clearScreenshot}
              disabled={submitting}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-coral transition hover:bg-coral-soft"
              aria-label="Remove screenshot"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={submitting}
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-pine/35 bg-cream/70 px-4 py-3 text-xs font-bold text-pine transition hover:border-pine hover:bg-mint-50 active:scale-[0.99] disabled:opacity-60"
          >
            <ImagePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Tap to attach a screenshot of the error</span>
          </button>
        )}
      </div>

      <div className="mt-3 flex items-start gap-2 rounded-2xl border border-ink/10 bg-cream/70 px-3 py-2.5 text-[11px] leading-5 text-ink-muted">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pine" aria-hidden="true" />
        <p>
          Sent from your account:{' '}
          <span className="font-semibold text-ink">{accountLabel}</span>. Only the ParkPing owner
          receives your report and screenshot.
        </p>
      </div>

      {error ? (
        <div
          role="alert"
          className="mt-3 rounded-2xl border border-coral/20 bg-coral-soft px-3.5 py-2.5 text-xs font-medium text-[#A83A24]"
        >
          {error}
        </div>
      ) : null}

      <div className="mt-4 flex justify-end">
        <Button
          onClick={() => void handleSubmit()}
          loading={submitting}
          disabled={submitting}
          leftIcon={Send}
          className="w-full sm:w-auto"
        >
          Send report
        </Button>
      </div>
    </section>
  );
}
