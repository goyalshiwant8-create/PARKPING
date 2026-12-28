import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BellOff,
  BellRing,
  Camera,
  CheckCircle2,
  Clock3,
  Download,
  Inbox,
  Loader2,
  MapPin,
  MessageSquare,
  PhoneCall,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import type { OwnerAlertItem, OwnerVehicle, QuickReplyCode } from '../lib/types';
import { api, errorMessage } from '../lib/api';
import {
  CHANNEL_LABEL,
  QUICK_REPLIES,
  REASON_META,
  quickReplyLabel,
} from '../lib/constants';
import { cn } from '../lib/cn';
import { formatCallDuration, formatDateTime, timeAgo } from '../lib/format';
import { useToast } from '../context/ToastContext';
import {
  Badge,
  Button,
  EmptyState,
  LiveDot,
  Modal,
  SelectInput,
  TextInput,
  type BadgeTone,
} from './ui';
import { Plate, reasonIcon } from './brand';

interface AlertsPanelProps {
  vehicles: OwnerVehicle[];
  onUnreadCountChange?: (count: number) => void;
}

const STATUS_META: Record<
  OwnerAlertItem['status'],
  { label: string; tone: BadgeTone }
> = {
  sent: { label: 'Waiting for reply', tone: 'warning' },
  acknowledged: { label: 'Seen by owner', tone: 'info' },
  replied: { label: 'Replied', tone: 'success' },
};

function callStatusBadge(
  alert: OwnerAlertItem,
): { label: string; tone: BadgeTone; dot?: boolean } | null {
  switch (alert.callStatus) {
    case 'ringing':
      return { label: 'Ringing…', tone: 'warning', dot: true };
    case 'connected':
      return {
        label:
          alert.callDurationSec !== null && alert.callDurationSec !== undefined
            ? `Answered · ${formatCallDuration(alert.callDurationSec)}`
            : 'Answered',
        tone: 'success',
        dot: true,
      };
    case 'ended':
      return {
        label:
          alert.callDurationSec !== null && alert.callDurationSec !== undefined
            ? `Answered · ${formatCallDuration(alert.callDurationSec)}`
            : 'Answered',
        tone: 'success',
      };
    case 'missed':
      return { label: 'Missed Call', tone: 'danger' };
    case 'declined':
      return { label: 'Declined', tone: 'neutral' };
    default:
      return null;
  }
}

function audioExtension(mimeType: string): string {
  const base = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'audio/mp4') return 'm4a';
  if (base === 'audio/ogg') return 'ogg';
  if (base === 'audio/mpeg') return 'mp3';
  return 'webm';
}

function CallRecordingPlayer({
  alert,
  onDeleted,
}: {
  alert: OwnerAlertItem;
  onDeleted: (alertId: string) => void;
}) {
  const { toast } = useToast();
  const [recording, setRecording] = useState<{ url: string; mime: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!alert.hasRecording) {
      setRecording(null);
      setLoading(false);
      setFailed(false);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setFailed(false);
    setRecording(null);

    api
      .getCallRecording(alert.id)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setRecording({ url: objectUrl, mime: blob.type || 'audio/webm' });
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setFailed(true);
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [alert.id, alert.hasRecording, alert.recordingExpiresAt]);

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await api.deleteCallRecording(alert.id);
      setRecording(null);
      onDeleted(alert.id);
      toast('Call recording deleted.', 'success');
    } catch (err) {
      toast(errorMessage(err, 'Could not delete this recording. Please try again.'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="mt-3 rounded-2xl border border-pine/15 bg-mint-50/70 p-3 sm:mt-4 sm:p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[11px] font-bold text-pine">
          <PhoneCall className="h-3.5 w-3.5" aria-hidden="true" />
          Call recording
        </p>
        <span className="text-[10px] font-medium text-ink-muted">
          Auto-deletes in 7 days
          {alert.recordingExpiresAt ? ` · ${formatDateTime(alert.recordingExpiresAt)}` : ''}
        </span>
      </div>

      {loading ? (
        <p className="mt-2.5 flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-pine" aria-hidden="true" />
          Loading private recording…
        </p>
      ) : failed || !recording ? (
        <p className="mt-2.5 text-[11px] font-medium text-ink-muted">
          This recording is no longer available.
        </p>
      ) : (
        <>
          <audio
            controls
            preload="metadata"
            src={recording.url}
            className="mt-2.5 h-10 w-full accent-[#0E5A43]"
          >
            Your browser does not support inline audio playback.
          </audio>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <a
              href={recording.url}
              download={`parkping-call-${alert.id}.${audioExtension(recording.mime)}`}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-pine/20 bg-white px-3 py-1.5 text-[11px] font-bold text-pine transition hover:border-pine/40 hover:bg-mint-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download
            </a>
            <button
              type="button"
              disabled={deleting}
              onClick={() => void handleDelete()}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-coral/20 bg-white px-3 py-1.5 text-[11px] font-bold text-[#A83A24] transition hover:bg-coral-soft disabled:opacity-50"
            >
              {deleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Delete Recording
            </button>
          </div>
        </>
      )}
      <p className="mt-2 flex items-center gap-1.5 text-[10px] leading-4 text-ink-muted">
        <ShieldCheck className="h-3 w-3 shrink-0 text-pine" aria-hidden="true" />
        Private to you. Never shown on public scan pages.
      </p>
    </div>
  );
}

function AlertTrustBadge({ alert }: { alert: OwnerAlertItem }) {
  if (alert.verificationType === 'gps_verified') {
    const label =
      alert.distanceMeters !== null && Number.isFinite(alert.distanceMeters)
        ? `Verified Nearby (${Math.max(0, Math.round(alert.distanceMeters))}m)`
        : 'Verified Nearby';
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full border border-pine/20 bg-mint-100 px-2.5 py-1 text-[10px] font-bold text-pine sm:text-[11px]"
        title="Scanner GPS matched your saved parking spot"
      >
        <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
        {label}
      </span>
    );
  }
  if (alert.verificationType === 'live_camera') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-full border border-pine/20 bg-mint-100 px-2.5 py-1 text-[10px] font-bold text-pine sm:text-[11px]"
        title="Scanner captured a fresh in-app live camera photo"
      >
        <Camera className="h-3 w-3 shrink-0" aria-hidden="true" />
        Live Camera Verified
      </span>
    );
  }
  return null;
}

/** Fetches the proof privately with owner auth and opens it in a clean zoom modal. */
function LiveProofThumbnail({ alert }: { alert: OwnerAlertItem }) {
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setFailed(false);

    api
      .getAlertProof(alert.id)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setProofUrl(objectUrl);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setFailed(true);
        setLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [alert.id]);

  if (failed) {
    return (
      <span className="inline-flex h-12 items-center rounded-xl border border-ink/10 bg-cream px-2.5 text-[10px] font-medium text-ink-muted sm:h-14">
        Proof unavailable
      </span>
    );
  }

  if (loading || !proofUrl) {
    return (
      <span
        className="flex h-12 w-16 shrink-0 items-center justify-center rounded-xl border border-ink/10 bg-cream sm:h-14 sm:w-20"
        aria-label="Loading live camera proof"
      >
        <Loader2 className="h-4 w-4 animate-spin text-pine" aria-hidden="true" />
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setZoomOpen(true)}
        className="group relative h-12 w-16 shrink-0 overflow-hidden rounded-xl border border-pine/20 bg-ink shadow-sm transition hover:border-pine/45 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pine sm:h-14 sm:w-20"
        aria-label={`View live camera proof from the scanner for ${alert.vehicleLabel}`}
      >
        <img
          src={proofUrl}
          alt="Live camera proof from scanner"
          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
        />
        <span className="absolute bottom-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/65 text-white shadow-sm">
          <ZoomIn className="h-3 w-3" aria-hidden="true" />
        </span>
      </button>

      <Modal
        open={zoomOpen}
        onClose={() => setZoomOpen(false)}
        title="Live camera proof"
        description={`Captured by the scanner for ${alert.vehicleLabel} ${
          alert.createdAt ? timeAgo(alert.createdAt) : ''
        }. Stored privately and auto-deletes 24h after the alert.`}
        size="md"
        footer={
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[11px] text-ink-muted">
              {alert.proofExpiresAt
                ? `Deletes automatically by ${formatDateTime(alert.proofExpiresAt)}`
                : 'Deletes automatically after 24h'}
            </p>
            <Button variant="secondary" onClick={() => setZoomOpen(false)}>
              Close
            </Button>
          </div>
        }
      >
        <div className="overflow-hidden rounded-2xl border border-ink/10 bg-ink">
          <img
            src={proofUrl}
            alt={`Live camera proof captured for ${alert.vehicleLabel}`}
            className="mx-auto max-h-[66dvh] w-full object-contain"
          />
        </div>
        <p className="mt-3 flex items-center gap-1.5 text-[11px] leading-4 text-ink-muted">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-pine" aria-hidden="true" />
          Only you can view this photo. It is never shown on public scan pages.
        </p>
      </Modal>
    </>
  );
}

export function AlertsPanel({ vehicles, onUnreadCountChange }: AlertsPanelProps) {
  const { toast } = useToast();

  const [alerts, setAlerts] = useState<OwnerAlertItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [vehicleFilter, setVehicleFilter] = useState('');
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [replyError, setReplyError] = useState<{ id: string; message: string } | null>(null);
  const [customFor, setCustomFor] = useState<string | null>(null);
  const [customText, setCustomText] = useState('');
  const [mutingId, setMutingId] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const response = await api.getAlerts({
          vehicleId: vehicleFilter || undefined,
          unreadOnly: unreadOnly || undefined,
        });
        setAlerts(response.alerts);
        setError(null);
        setLastUpdated(new Date());
        if (!vehicleFilter && !unreadOnly) {
          onUnreadCountChange?.(
            response.alerts.filter((alert) => alert.status !== 'replied').length,
          );
        }
      } catch (err) {
        if (!silent) setError(errorMessage(err, 'Could not load your alerts.'));
      } finally {
        if (!silent) setLoading(false);
        setRefreshing(false);
      }
    },
    [onUnreadCountChange, unreadOnly, vehicleFilter],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      void load(true);
    }, 10_000);

    const onVisible = () => {
      if (!document.hidden) void load(true);
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const waitingCount = useMemo(
    () => alerts.filter((alert) => alert.status !== 'replied').length,
    [alerts],
  );

  const handleRefresh = () => {
    setRefreshing(true);
    void load(true);
  };

  const handleReply = async (
    alert: OwnerAlertItem,
    quickReplyCode: QuickReplyCode,
    customReply?: string,
  ) => {
    if (quickReplyCode === 'custom' && !customReply?.trim()) {
      setReplyError({ id: alert.id, message: 'Write a short reply before sending.' });
      return;
    }

    setReplyingId(alert.id);
    setReplyError(null);
    try {
      const response = await api.replyToAlert(alert.id, {
        quickReplyCode,
        customReply: quickReplyCode === 'custom' ? customReply?.trim() : undefined,
      });
      setAlerts((current) =>
        current.map((item) => (item.id === response.alert.id ? response.alert : item)),
      );
      setCustomFor(null);
      setCustomText('');
      toast('Reply sent. The scanner sees it live.', 'success');
    } catch (err) {
      setReplyError({
        id: alert.id,
        message: errorMessage(err, 'Could not send the reply.'),
      });
    } finally {
      setReplyingId(null);
    }
  };

  const handleRecordingDeleted = (alertId: string) => {
    setAlerts((current) =>
      current.map((item) =>
        item.id === alertId
          ? { ...item, hasRecording: false, recordingExpiresAt: null }
          : item,
      ),
    );
  };

  const handleMuteScanner = async (alert: OwnerAlertItem) => {
    if (mutingId) return;
    setMutingId(alert.id);
    try {
      await api.muteAlertScanner(alert.id);
      setAlerts((current) =>
        current.map((item) =>
          item.id === alert.id ? { ...item, isScannerMuted: true } : item,
        ),
      );
      toast('Scanner muted for 24h. Repeat alerts from this device are ignored.', 'success');
    } catch (err) {
      toast(errorMessage(err, 'Could not mute this scanner. Please try again.'), 'error');
    } finally {
      setMutingId(null);
    }
  };

  return (
    <div className="space-y-3 sm:space-y-5">
      <div className="flex flex-col gap-2.5 rounded-2xl border border-ink/10 bg-white p-2.5 shadow-card sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:rounded-3xl sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-full border border-ink/10 bg-cream p-1">
            <button
              type="button"
              onClick={() => setUnreadOnly(false)}
              className={cn(
                'inline-flex min-h-[40px] items-center justify-center rounded-full px-3.5 py-1.5 text-xs font-bold transition sm:min-h-0',
                !unreadOnly ? 'bg-pine text-cream shadow-sm' : 'text-ink-muted hover:text-ink',
              )}
            >
              All alerts
            </button>
            <button
              type="button"
              onClick={() => setUnreadOnly(true)}
              className={cn(
                'inline-flex min-h-[40px] items-center justify-center rounded-full px-3.5 py-1.5 text-xs font-bold transition sm:min-h-0',
                unreadOnly ? 'bg-pine text-cream shadow-sm' : 'text-ink-muted hover:text-ink',
              )}
            >
              Needs reply
            </button>
          </div>

          {vehicles.length > 1 ? (
            <SelectInput
              value={vehicleFilter}
              onChange={(event) => setVehicleFilter(event.target.value)}
              aria-label="Filter alerts by vehicle"
              className="h-10 w-auto min-w-[150px] rounded-full py-0 pl-3.5 pr-8 text-xs font-semibold sm:h-9"
            >
              <option value="">All vehicles</option>
              {vehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>
                  {vehicle.vehicleLabel}
                </option>
              ))}
            </SelectInput>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 sm:justify-end">
          <LiveDot label="Live inbox" />
          <span className="hidden text-[11px] font-medium text-ink-muted sm:inline">
            {lastUpdated ? `Updated ${timeAgo(lastUpdated.toISOString())}` : 'Updates every 10s'}
          </span>
          <button
            type="button"
            onClick={handleRefresh}
            className="flex h-10 w-10 items-center justify-center rounded-full text-ink-muted transition hover:bg-ink/5 hover:text-ink"
            aria-label="Refresh alerts"
          >
            <RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1.5 px-0.5 sm:gap-2 sm:px-1">
        <p className="text-[11px] font-semibold text-ink-muted sm:text-xs">
          {alerts.length} {alerts.length === 1 ? 'alert' : 'alerts'}
          {waitingCount > 0 ? ` · ${waitingCount} waiting on you` : ''}
        </p>
        <p className="flex items-center gap-1.5 text-[10px] font-medium text-ink-muted sm:text-[11px]">
          <ShieldCheck className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
          Scanner identities stay private
        </p>
      </div>

      {error ? (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-coral/20 bg-coral-soft p-3 sm:flex-row sm:items-center sm:justify-between sm:p-4">
          <p className="text-xs font-medium text-[#A83A24] sm:text-sm">{error}</p>
          <Button variant="secondary" size="sm" onClick={handleRefresh} className="h-10 sm:h-9">
            Try again
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-2.5 sm:space-y-3">
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className="rounded-2xl border border-ink/10 bg-white p-3.5 sm:rounded-3xl sm:p-5"
            >
              <div className="flex items-center gap-2.5 sm:gap-3">
                <div className="skeleton h-9 w-9 rounded-xl sm:h-11 sm:w-11 sm:rounded-2xl" />
                <div className="flex-1 space-y-2">
                  <div className="skeleton h-3.5 w-1/3" />
                  <div className="skeleton h-3 w-1/4" />
                </div>
              </div>
              <div className="mt-3 space-y-2 sm:mt-4">
                <div className="skeleton h-3 w-full" />
                <div className="skeleton h-3 w-2/3" />
              </div>
            </div>
          ))}
        </div>
      ) : alerts.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title={unreadOnly ? 'Nothing waiting on you' : 'No alerts yet'}
          description={
            unreadOnly
              ? 'Every alert has a reply. New pings will appear here the moment someone scans your QR.'
              : 'When someone scans one of your QR stickers and taps a reason, their private alert lands here in real time.'
          }
        />
      ) : (
        <div className="space-y-2.5 sm:space-y-3">
          {alerts.map((alert) => {
            const meta = REASON_META[alert.reasonCode];
            const Icon = reasonIcon(alert.reasonCode);
            const status = STATUS_META[alert.status] ?? STATUS_META.sent;
            const voiceCallStatus = alert.reasonCode === 'voice_call' ? callStatusBadge(alert) : null;
            const isCustom = customFor === alert.id;
            const replyText = alert.ownerReplyText || quickReplyLabel(alert.quickReplyCode);
            const busy = replyingId === alert.id;

            return (
              <article
                key={alert.id}
                className={cn(
                  'overflow-hidden rounded-2xl border bg-white shadow-card transition sm:rounded-3xl',
                  alert.status === 'sent' ? 'border-amber/40' : 'border-ink/10',
                )}
              >
                <div className="flex flex-col gap-2.5 p-3 sm:flex-row sm:items-start sm:gap-4 sm:p-5">
                  <div
                    className={cn(
                      'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl sm:h-11 sm:w-11 sm:rounded-2xl',
                      meta.urgent ? 'bg-coral-soft text-coral' : 'bg-mint-100 text-pine',
                    )}
                  >
                    <Icon className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h3 className="text-sm font-bold text-ink">{meta.label}</h3>
                      {meta.urgent && alert.reasonCode !== 'voice_call' ? (
                        <Badge tone="danger">Urgent</Badge>
                      ) : null}
                      {voiceCallStatus ? (
                        <Badge tone={voiceCallStatus.tone} dot={voiceCallStatus.dot}>
                          {voiceCallStatus.label}
                        </Badge>
                      ) : (
                        <Badge tone={status.tone}>{status.label}</Badge>
                      )}
                      <span
                        className="ml-auto flex items-center gap-1 text-[10px] font-medium text-ink-muted sm:text-[11px]"
                        title={formatDateTime(alert.createdAt)}
                      >
                        <Clock3 className="h-3 w-3" aria-hidden="true" />
                        {timeAgo(alert.createdAt)}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-1.5 sm:mt-1.5 sm:gap-2">
                      <span className="text-xs font-semibold text-ink-soft">{alert.vehicleLabel}</span>
                      <Plate value={alert.maskedPlate} size="sm" muted />
                      <span className="font-mono text-[10px] font-semibold text-pine">
                        {alert.publicTag}
                      </span>
                    </div>

                    {alert.verificationType ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <AlertTrustBadge alert={alert} />
                        {alert.verificationType === 'live_camera' && alert.hasProof ? (
                          <LiveProofThumbnail alert={alert} />
                        ) : alert.verificationType === 'live_camera' ? (
                          <span className="text-[10px] font-medium text-ink-muted">
                            Proof expired
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {alert.message ? (
                      <blockquote className="mt-2 rounded-xl border-l-[3px] border-pine/40 bg-cream px-3 py-2 text-xs leading-5 text-ink-soft sm:mt-3 sm:rounded-2xl sm:px-3.5 sm:py-2.5 sm:text-sm sm:leading-6">
                        “{alert.message}”
                      </blockquote>
                    ) : null}

                    {alert.scannerHint ? (
                      <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-ink-muted sm:mt-2">
                        <MessageSquare className="h-3 w-3" aria-hidden="true" />
                        {alert.scannerHint}
                      </p>
                    ) : null}

                    {alert.reasonCode === 'voice_call' && alert.hasRecording ? (
                      <CallRecordingPlayer alert={alert} onDeleted={handleRecordingDeleted} />
                    ) : null}

                    <div className="mt-2 flex flex-wrap items-center gap-1.5 sm:mt-3">
                      <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-ink-muted">
                        Delivered
                      </span>
                      {alert.deliveryChannels.length > 0 ? (
                        alert.deliveryChannels.map((channel) => (
                          <Badge key={channel} tone="neutral">
                            {CHANNEL_LABEL[channel] ?? channel}
                          </Badge>
                        ))
                      ) : (
                        <Badge tone="neutral">In-app</Badge>
                      )}
                    </div>

                    {replyText && alert.status === 'replied' ? (
                      <div className="mt-2.5 flex items-start gap-2.5 rounded-2xl bg-mint-100 px-3 py-2.5 sm:mt-4 sm:px-3.5 sm:py-3">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-pine" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-pine">
                            Your reply
                          </p>
                          <p className="mt-0.5 text-xs font-medium leading-5 text-ink sm:text-sm sm:leading-6">
                            {replyText}
                          </p>
                          {alert.repliedAt ? (
                            <p className="mt-0.5 text-[10px] text-ink-muted">
                              {formatDateTime(alert.repliedAt)}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    ) : alert.reasonCode === 'voice_call' ? (
                      <div className="mt-2.5 flex items-start gap-2.5 rounded-2xl border border-pine/15 bg-mint-50 px-3 py-2.5 sm:mt-4 sm:px-3.5 sm:py-3">
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-pine" aria-hidden="true" />
                        <p className="text-[11px] leading-5 text-ink-soft">
                          Private in-app voice call — no phone number was shared with the scanner.
                        </p>
                      </div>
                    ) : (
                      <div className="mt-2.5 rounded-2xl border border-ink/10 bg-cream p-2.5 sm:mt-4 sm:p-3">
                        <p className="flex items-center gap-1.5 text-[11px] font-bold text-ink">
                          <BellRing className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
                          Reply in one tap
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5 sm:mt-2.5">
                          {QUICK_REPLIES.map((reply) => (
                            <button
                              key={reply.code}
                              type="button"
                              disabled={busy}
                              onClick={() => handleReply(alert, reply.code)}
                              className="inline-flex min-h-[40px] items-center justify-center rounded-full border border-pine/20 bg-white px-3 py-1.5 text-[11px] font-bold text-pine transition hover:border-pine/40 hover:bg-mint-50 disabled:opacity-50 sm:min-h-0"
                            >
                              {reply.label}
                            </button>
                          ))}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setCustomFor(isCustom ? null : alert.id);
                              setCustomText('');
                              setReplyError(null);
                            }}
                            className={cn(
                              'inline-flex min-h-[40px] items-center justify-center rounded-full border px-3 py-1.5 text-[11px] font-bold transition disabled:opacity-50 sm:min-h-0',
                              isCustom
                                ? 'border-ink/20 bg-ink text-cream'
                                : 'border-ink/15 bg-white text-ink-muted hover:border-ink/30 hover:text-ink',
                            )}
                          >
                            Custom
                          </button>
                        </div>

                        {isCustom ? (
                          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                            <TextInput
                              value={customText}
                              onChange={(event) => setCustomText(event.target.value)}
                              placeholder="e.g. Stuck in a meeting, will move in 10 min"
                              maxLength={240}
                              className="h-10 flex-1 rounded-full py-2 text-xs"
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  void handleReply(alert, 'custom', customText);
                                }
                              }}
                              aria-label="Custom reply"
                            />
                            <div className="flex gap-2">
                              <Button
                                size="sm"
                                leftIcon={Send}
                                loading={busy}
                                className="h-10 sm:h-9"
                                onClick={() => void handleReply(alert, 'custom', customText)}
                              >
                                Send
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-10 w-10 px-0 sm:h-9 sm:w-9"
                                onClick={() => setCustomFor(null)}
                                aria-label="Cancel custom reply"
                              >
                                <X className="h-4 w-4" aria-hidden="true" />
                              </Button>
                            </div>
                          </div>
                        ) : null}

                        {busy ? (
                          <p className="mt-2 text-[11px] font-medium text-pine">Sending reply…</p>
                        ) : null}
                        {replyError?.id === alert.id ? (
                          <p className="mt-2 text-[11px] font-medium text-coral">
                            {replyError.message}
                          </p>
                        ) : null}
                      </div>
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-ink/[0.06] pt-2.5">
                      <p className="text-[10px] leading-4 text-ink-muted">
                        Spam or prank? Mute this scanner for 24h.
                      </p>
                      {alert.isScannerMuted ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-pine/15 bg-mint-50 px-2.5 py-1 text-[10px] font-bold text-pine sm:text-[11px]">
                          <BellOff className="h-3 w-3" aria-hidden="true" />
                          Muted (24h)
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={mutingId === alert.id}
                          onClick={() => void handleMuteScanner(alert)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-ink/15 bg-white px-2.5 py-1 text-[10px] font-bold text-ink-muted transition hover:border-ink/30 hover:text-ink disabled:opacity-50 sm:min-h-[32px] sm:text-[11px]"
                          aria-label={`Mute scanner for ${alert.vehicleLabel} for 24 hours`}
                        >
                          {mutingId === alert.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <BellOff className="h-3 w-3" aria-hidden="true" />
                          )}
                          Mute Scanner (24h)
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
