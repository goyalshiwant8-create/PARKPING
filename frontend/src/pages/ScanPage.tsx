import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  Clock3,
  Loader2,
  Lock,
  Pause,
  RefreshCw,
  Send,
  ShieldCheck,
  User,
} from 'lucide-react';
import type {
  AlertReasonCode,
  NotificationChannel,
  PublicAlertStatus,
  PublicScanVehicle,
} from '../lib/types';
import {
  api,
  assetUrl,
  errorMessage,
  isApiError,
  isServerWakeUpError,
} from '../lib/api';
import {
  CHANNEL_LABEL,
  REASON_META,
  VEHICLE_TYPE_LABEL,
  getPresetReasons,
  quickReplyLabel,
} from '../lib/constants';
import { deviceHint, formatCountdown, timeAgo } from '../lib/format';
import { cn } from '../lib/cn';
import { usePageTitle } from '../lib/usePageTitle';
import {
  Badge,
  Button,
  Field,
  LiveDot,
  LoadingPanel,
  TextArea,
  buttonClasses,
} from '../components/ui';
import { Logo, Plate, PrivacyPill, reasonIcon, vehicleIcon } from '../components/brand';

interface StoredAlert {
  alertId: string;
  scannerViewToken: string;
  createdAt: string;
  reasonCode: AlertReasonCode;
  deliveryChannels: NotificationChannel[];
}

interface LoadFailure {
  message: string;
  invalid: boolean;
  waking: boolean;
}

const STORAGE_PREFIX = 'parkping_scan_alert:';

function isReasonCode(value: unknown): value is AlertReasonCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(REASON_META, value);
}

function readStoredAlert(token: string): StoredAlert | null {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${token}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAlert>;
    if (
      typeof parsed.alertId !== 'string' ||
      typeof parsed.scannerViewToken !== 'string' ||
      typeof parsed.createdAt !== 'string' ||
      !isReasonCode(parsed.reasonCode)
    ) {
      return null;
    }
    return {
      alertId: parsed.alertId,
      scannerViewToken: parsed.scannerViewToken,
      createdAt: parsed.createdAt,
      reasonCode: parsed.reasonCode,
      deliveryChannels: Array.isArray(parsed.deliveryChannels)
        ? (parsed.deliveryChannels as NotificationChannel[])
        : [],
    };
  } catch {
    return null;
  }
}

function writeStoredAlert(token: string, alert: StoredAlert): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${token}`, JSON.stringify(alert));
  } catch {
    /* Storage may be unavailable in private browsing; the in-memory flow still works. */
  }
}

function clearStoredAlert(token: string): void {
  try {
    window.localStorage.removeItem(`${STORAGE_PREFIX}${token}`);
  } catch {
    /* noop */
  }
}

export default function ScanPage() {
  const { token, qrId } = useParams<{ token?: string; qrId?: string }>();
  // `/v/:token` is the locked contract route; `/scan/:qrId` is kept as a friendly alias.
  const qrToken = token ?? qrId ?? '';

  const [vehicle, setVehicle] = useState<PublicScanVehicle | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<LoadFailure | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [photoFailed, setPhotoFailed] = useState(false);

  const [selectedReason, setSelectedReason] = useState<AlertReasonCode | null>(null);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  const [activeAlert, setActiveAlert] = useState<StoredAlert | null>(null);
  const [alertStatus, setAlertStatus] = useState<PublicAlertStatus | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  const reasons = useMemo(() => getPresetReasons(vehicle?.presetReasons), [vehicle?.presetReasons]);
  const VehicleIcon = vehicleIcon(vehicle?.vehicleType ?? 'car');

  usePageTitle(vehicle ? `${vehicle.vehicleLabel} · ParkPing` : 'Parking scan · ParkPing');

  // Reset per-QR state whenever the scanned token changes.
  useEffect(() => {
    setVehicle(null);
    setPhotoFailed(false);
    setLoadError(null);
    setSelectedReason(null);
    setMessage('');
    setSendError(null);
    setCooldown(0);
    setPollError(null);
    setAlertStatus(null);
    setActiveAlert(qrToken ? readStoredAlert(qrToken) : null);
  }, [qrToken]);

  // Load the zero-PII public vehicle view.
  useEffect(() => {
    let cancelled = false;

    if (!qrToken) {
      setLoading(false);
      setLoadError({ message: 'This QR link is incomplete.', invalid: true, waking: false });
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setLoadError(null);
    api
      .getScanVehicle(qrToken)
      .then((result) => {
        if (cancelled) return;
        setVehicle(result);
        setPhotoFailed(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const apiError = isApiError(error) ? error : null;
        const waking = isServerWakeUpError(error);
        // Only a structured QR_NOT_FOUND from the API means the sticker is stale.
        // Proxy/network 5xx or 404 HTML responses during a Render cold start must
        // stay retryable instead of showing "This parking QR is not available".
        const invalid = !waking && apiError?.code === 'QR_NOT_FOUND';
        setLoadError({
          message: waking
            ? 'The ParkPing server is waking up. Tap Try again in a few seconds.'
            : errorMessage(error, 'Could not load this parking QR.'),
          invalid,
          waking,
        });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [qrToken, reloadKey]);

  // Count down rate-limit retry windows.
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldown((value) => (value > 0 ? value - 1 : 0));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  // Poll for the owner's live reply while an alert is active.
  useEffect(() => {
    if (!qrToken || !activeAlert || !vehicle) return;

    let cancelled = false;
    let timer: number | undefined;
    let stopped = false;

    const poll = async () => {
      try {
        const next = await api.getScanAlertStatus(
          qrToken,
          activeAlert.alertId,
          activeAlert.scannerViewToken,
        );
        if (cancelled) return;
        setAlertStatus(next);
        setPollError(null);
        if (next.status === 'replied') {
          stopped = true;
          return;
        }
      } catch (error: unknown) {
        if (cancelled) return;
        if (
          isApiError(error) &&
          (error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND')
        ) {
          setPollError(errorMessage(error, 'This alert is no longer available.'));
          stopped = true;
          return;
        }
        // Network hiccups and cold-start wake-ups are retried silently on the next tick.
      }

      if (!cancelled && !stopped) {
        timer = window.setTimeout(() => {
          void poll();
        }, 3000);
      }
    };

    void poll();

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [activeAlert, qrToken, vehicle]);

  const handleSend = async () => {
    if (!vehicle || !qrToken || sending || cooldown > 0) return;
    if (!vehicle.isActive) return;
    if (!selectedReason) {
      setSendError('Choose a reason first.');
      return;
    }

    setSending(true);
    setSendError(null);
    try {
      const response = await api.createScanAlert(qrToken, {
        reasonCode: selectedReason,
        message: message.trim() || undefined,
        scannerHint: deviceHint(),
      });
      const stored: StoredAlert = {
        alertId: response.alertId,
        scannerViewToken: response.scannerViewToken,
        createdAt: response.createdAt,
        reasonCode: selectedReason,
        deliveryChannels: response.deliveryChannels,
      };
      setActiveAlert(stored);
      writeStoredAlert(qrToken, stored);
      setAlertStatus({
        alertId: response.alertId,
        status: response.status,
        reasonCode: selectedReason,
        quickReplyCode: null,
        ownerReplyText: null,
        createdAt: response.createdAt,
        repliedAt: null,
      });
      setPollError(null);
      setMessage('');
    } catch (error: unknown) {
      if (isApiError(error) && error.code === 'QR_PAUSED') {
        setSendError(errorMessage(error, 'Alerts are paused for this vehicle.'));
        setReloadKey((value) => value + 1);
      } else {
        setSendError(
          isServerWakeUpError(error)
            ? 'The ParkPing server is waking up. Please try again in a moment.'
            : errorMessage(error, 'Could not send your alert. Please try again.'),
        );
        if (isApiError(error) && error.code === 'RATE_LIMITED') {
          setCooldown(error.retryAfterSeconds ?? 30);
        }
      }
    } finally {
      setSending(false);
    }
  };

  const handleSendAnother = () => {
    if (qrToken) clearStoredAlert(qrToken);
    setActiveAlert(null);
    setAlertStatus(null);
    setPollError(null);
    setSelectedReason(null);
    setMessage('');
    setSendError(null);
  };

  const currentStatus = alertStatus?.status ?? 'sent';
  const replied = currentStatus === 'replied';
  const replyText =
    alertStatus?.ownerReplyText || quickReplyLabel(alertStatus?.quickReplyCode ?? null);
  const activeReasonLabel = activeAlert
    ? reasons.find((reason) => reason.code === activeAlert.reasonCode)?.label ??
      REASON_META[activeAlert.reasonCode].label
    : '';

  return (
    <div className="min-h-screen bg-cream">
      <div className="pointer-events-none fixed inset-0 grid-bg opacity-35" aria-hidden="true" />
      <div className="relative mx-auto flex min-h-screen w-full max-w-lg flex-col px-4 pb-8 pt-4 sm:px-5 sm:pt-6">
        <header className="flex items-center justify-between gap-3">
          <Logo size="sm" />
          <PrivacyPill label="No phone number shared" />
        </header>

        <main className="mt-5 flex-1 space-y-4">
          {loading && !vehicle ? (
            <LoadingPanel label="Loading parking details…" />
          ) : loadError && !vehicle ? (
            <section className="rounded-4xl border border-ink/10 bg-white p-6 text-center shadow-card">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-coral-soft text-coral">
                {loadError.invalid ? (
                  <AlertTriangle className="h-6 w-6" aria-hidden="true" />
                ) : (
                  <RefreshCw className="h-6 w-6" aria-hidden="true" />
                )}
              </div>
              <h1 className="mt-4 font-display text-xl font-extrabold tracking-tight text-ink">
                {loadError.invalid
                  ? 'This parking QR is not available'
                  : loadError.waking
                    ? 'Server is waking up'
                    : 'Could not load this QR'}
              </h1>
              <p className="mt-2 text-sm leading-6 text-ink-muted">{loadError.message}</p>
              <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
                {!loadError.invalid ? (
                  <Button
                    leftIcon={RefreshCw}
                    onClick={() => setReloadKey((value) => value + 1)}
                  >
                    Try again
                  </Button>
                ) : null}
                <Link
                  to="/"
                  className={buttonClasses(loadError.invalid ? 'primary' : 'secondary', 'md')}
                >
                  ParkPing home
                </Link>
              </div>
            </section>
          ) : vehicle ? (
            <>
              <article className="overflow-hidden rounded-4xl border border-ink/10 bg-white shadow-card">
                <div className="relative aspect-[16/10] overflow-hidden bg-gradient-to-br from-mint-100 via-cream to-sand">
                  {vehicle.photoUrl && !photoFailed ? (
                    <img
                      src={assetUrl(vehicle.photoUrl)}
                      alt={vehicle.vehicleLabel}
                      className="h-full w-full object-cover"
                      onError={() => setPhotoFailed(true)}
                    />
                  ) : (
                    <div className="relative flex h-full items-center justify-center overflow-hidden">
                      <div className="absolute inset-0 dotted-bg opacity-40" aria-hidden="true" />
                      <div className="relative flex flex-col items-center gap-2 text-pine/65">
                        <VehicleIcon className="h-12 w-12" strokeWidth={1.4} aria-hidden="true" />
                        <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-muted">
                          {vehicle.photoUrl ? 'Photo unavailable' : 'Vehicle photo not added'}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="absolute left-3 top-3 flex flex-wrap items-center gap-1.5">
                    <Badge tone="neutral">{VEHICLE_TYPE_LABEL[vehicle.vehicleType]}</Badge>
                    {vehicle.isActive ? (
                      <Badge tone="success" dot>
                        Active
                      </Badge>
                    ) : (
                      <Badge tone="warning" dot>
                        Paused
                      </Badge>
                    )}
                  </div>
                  <span className="absolute right-3 top-3 rounded-full border border-pine/15 bg-white/90 px-2.5 py-1 font-mono text-[10px] font-bold text-pine backdrop-blur">
                    {vehicle.publicTag}
                  </span>
                </div>

                <div className="p-5">
                  <h1 className="font-display text-2xl font-extrabold leading-tight tracking-tight text-ink">
                    {vehicle.vehicleLabel}
                  </h1>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Plate value={vehicle.displayPlate} size="md" />
                    {vehicle.ownerDisplayName ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-soft">
                        <User className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
                        Owner: {vehicle.ownerDisplayName}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-3 flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
                    <Lock className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
                    License plate is shown exactly as the owner chose. Personal contact details
                    stay hidden.
                  </p>
                </div>
              </article>

              {loadError ? (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-xs font-medium text-[#A83A24]">
                  <span>{loadError.message}</span>
                  <button
                    type="button"
                    onClick={() => setReloadKey((value) => value + 1)}
                    className="shrink-0 rounded-full bg-white/70 px-3 py-1.5 text-[11px] font-bold transition hover:bg-white"
                  >
                    Retry
                  </button>
                </div>
              ) : null}

              {!vehicle.isActive ? (
                <div
                  role="status"
                  className="flex gap-3 rounded-3xl border border-amber/30 bg-amber-soft p-4"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/70 text-[#8A5B0A]">
                    <Pause className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="text-sm font-bold text-[#7A5009]">
                      Alerts are paused for this vehicle
                    </p>
                    <p className="mt-1 text-xs leading-5 text-[#7A5009]/90">
                      {vehicle.pausedMessage ||
                        'The owner has temporarily paused parking alerts. Please try again later.'}
                    </p>
                  </div>
                </div>
              ) : null}

              {activeAlert ? (
                <section
                  className={cn(
                    'rounded-4xl border p-5 shadow-card',
                    replied ? 'border-pine/20 bg-mint-50' : 'border-ink/10 bg-white',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {replied ? (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-pine">
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        Reply received
                      </span>
                    ) : (
                      <LiveDot label="Alert sent · Live" />
                    )}
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted">
                      <Clock3 className="h-3 w-3" aria-hidden="true" />
                      {timeAgo(activeAlert.createdAt)}
                    </span>
                  </div>

                  <h2 className="mt-2 font-display text-xl font-bold text-ink">
                    {replied ? 'The owner replied' : 'Waiting for the owner…'}
                  </h2>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <Badge tone={replied ? 'success' : 'neutral'}>{activeReasonLabel}</Badge>
                    {activeAlert.deliveryChannels.map((channel) => (
                      <Badge key={channel} tone="neutral">
                        {CHANNEL_LABEL[channel] ?? channel}
                      </Badge>
                    ))}
                  </div>

                  {replied ? (
                    <div className="mt-4 rounded-3xl border border-pine/15 bg-white p-4">
                      <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-pine">
                        Owner&apos;s reply
                      </p>
                      <p className="mt-2 text-lg font-bold leading-7 text-ink">
                        {replyText || 'The owner has replied.'}
                      </p>
                      {alertStatus?.repliedAt ? (
                        <p className="mt-1 text-[11px] text-ink-muted">
                          {timeAgo(alertStatus.repliedAt)}
                        </p>
                      ) : null}
                      <p className="mt-3 text-xs leading-5 text-ink-muted">
                        Show this screen to the owner if needed. Your identity stays anonymous too.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="mt-4 flex items-start gap-3 rounded-2xl bg-cream p-4">
                        <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-mint-100 text-pine">
                          <BellRing className="h-5 w-5" aria-hidden="true" />
                          <span
                            className="absolute inline-flex h-full w-full animate-ping rounded-2xl bg-pine/15"
                            aria-hidden="true"
                          />
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-extrabold text-ink">Coming in 2 mins</p>
                          <p className="mt-0.5 text-xs leading-5 text-ink-muted">
                            That is the most common quick reply. Keep this page open —{' '}
                            {currentStatus === 'acknowledged'
                              ? 'the owner has seen your alert and is replying.'
                              : 'the owner has been notified privately.'}
                          </p>
                        </div>
                      </div>
                      {pollError ? (
                        <div className="mt-3 rounded-2xl border border-coral/20 bg-coral-soft px-3.5 py-3">
                          <p className="text-xs font-medium leading-5 text-[#A83A24]">
                            {pollError}
                          </p>
                          {vehicle.isActive ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              className="mt-2.5"
                              leftIcon={RefreshCw}
                              onClick={handleSendAnother}
                            >
                              Start a new alert
                            </Button>
                          ) : null}
                        </div>
                      ) : (
                        <div className="mt-3 flex items-center justify-center gap-2 text-[11px] font-medium text-ink-muted">
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin text-pine"
                            aria-hidden="true"
                          />
                          Checking for a reply every few seconds…
                        </div>
                      )}
                    </>
                  )}

                  {replied && vehicle.isActive ? (
                    <Button
                      variant="secondary"
                      fullWidth
                      className="mt-4"
                      leftIcon={RefreshCw}
                      onClick={handleSendAnother}
                    >
                      Send another alert
                    </Button>
                  ) : null}
                </section>
              ) : vehicle.isActive ? (
                <section className="rounded-4xl border border-ink/10 bg-white p-5 shadow-card">
                  <p className="eyebrow">Private alert</p>
                  <h2 className="mt-1.5 font-display text-xl font-extrabold tracking-tight text-ink">
                    Why do you need the owner?
                  </h2>
                  <p className="mt-1.5 text-xs leading-5 text-ink-muted">
                    Tap a reason, add an optional note, and send. The owner sees only this alert —
                    never your identity or phone number.
                  </p>

                  <div
                    className="mt-4 space-y-2"
                    role="radiogroup"
                    aria-label="Alert reason"
                  >
                    {reasons.map((reason) => {
                      const Icon = reasonIcon(reason.code);
                      const meta = REASON_META[reason.code];
                      const selected = selectedReason === reason.code;
                      return (
                        <button
                          key={reason.code}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          disabled={sending}
                          onClick={() => {
                            setSelectedReason(reason.code);
                            setSendError(null);
                          }}
                          className={cn(
                            'flex w-full items-center gap-3 rounded-2xl border px-3.5 py-3 text-left transition disabled:opacity-60',
                            selected
                              ? 'border-pine bg-mint-50 ring-2 ring-pine/15'
                              : 'border-ink/10 bg-cream/40 hover:border-ink/25',
                            !selected && reason.urgent && 'border-coral/25',
                          )}
                        >
                          <span
                            className={cn(
                              'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
                              reason.urgent
                                ? 'bg-coral-soft text-coral'
                                : 'bg-mint-100 text-pine',
                            )}
                          >
                            <Icon className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-bold leading-5 text-ink">
                              {reason.label}
                            </span>
                            {meta?.description ? (
                              <span className="mt-0.5 block text-[11px] leading-4 text-ink-muted">
                                {meta.description}
                              </span>
                            ) : null}
                          </span>
                          {selected ? (
                            <CheckCircle2
                              className="h-5 w-5 shrink-0 text-pine"
                              aria-hidden="true"
                            />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  <Field
                    label="Add a note"
                    htmlFor="scan-note"
                    optional
                    hint={`${message.length}/280 characters`}
                    className="mt-4"
                  >
                    <TextArea
                      id="scan-note"
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                      placeholder="e.g. Your car is blocking the gate near Tower B."
                      maxLength={280}
                      rows={3}
                      disabled={sending}
                    />
                  </Field>

                  {cooldown > 0 ? (
                    <p className="mt-3 flex items-center gap-1.5 rounded-2xl bg-amber-soft px-3 py-2.5 text-xs font-semibold text-[#7A5009]">
                      <Clock3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      Too many alerts sent recently. Try again in {formatCountdown(cooldown)}.
                    </p>
                  ) : null}

                  {sendError ? (
                    <div
                      role="alert"
                      className="mt-3 rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-sm font-medium text-[#A83A24]"
                    >
                      {sendError}
                    </div>
                  ) : null}

                  <Button
                    fullWidth
                    size="lg"
                    className="mt-4"
                    leftIcon={Send}
                    rightIcon={ArrowRight}
                    loading={sending}
                    disabled={!selectedReason || cooldown > 0 || sending}
                    onClick={() => void handleSend()}
                  >
                    {sending ? 'Sending private alert…' : 'Send private alert'}
                  </Button>

                  <p className="mt-3 flex items-center justify-center gap-1.5 text-[11px] font-medium text-ink-muted">
                    <Lock className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
                    Anonymous · no login · no phone number shown
                  </p>
                </section>
              ) : null}
            </>
          ) : null}

          <Link
            to="/create"
            className="group block overflow-hidden rounded-3xl border border-pine/20 bg-pine p-4 text-cream shadow-card transition hover:bg-pine-dark"
          >
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-lime text-ink">
                <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold leading-5 text-cream">
                  अपनी गाड़ी के लिए भी ऐसा प्राइवेट QR बनवाएँ — Free में!
                </p>
                <p className="mt-0.5 text-[11px] leading-4 text-cream/65">
                  No app for scanners. No phone number on the sticker.
                </p>
              </div>
              <ArrowRight
                className="ml-auto h-4 w-4 shrink-0 text-lime transition group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </div>
          </Link>
        </main>

        <footer className="mt-5 text-center text-[10px] leading-4 text-ink-muted">
          ParkPing never shares your phone number or email with scanners.
        </footer>
      </div>
    </div>
  );
}
