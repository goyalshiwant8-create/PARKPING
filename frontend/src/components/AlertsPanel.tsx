import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  Clock3,
  Inbox,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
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
import { formatDateTime, timeAgo } from '../lib/format';
import { useToast } from '../context/ToastContext';
import {
  Badge,
  Button,
  EmptyState,
  LiveDot,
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
                      {meta.urgent ? <Badge tone="danger">Urgent</Badge> : null}
                      <Badge tone={status.tone}>{status.label}</Badge>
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
