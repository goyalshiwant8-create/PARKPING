import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Lock,
  MessageSquare,
  Send,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import type { OwnerAlertReplyPreview, QuickReplyCode } from '../lib/types';
import { api, errorMessage } from '../lib/api';
import {
  QUICK_REPLIES,
  REASON_META,
  quickReplyLabel,
} from '../lib/constants';
import { formatDateTime, timeAgo } from '../lib/format';
import { cn } from '../lib/cn';
import { usePageTitle } from '../lib/usePageTitle';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Field, LoadingPanel, TextArea, buttonClasses } from '../components/ui';
import { Logo, Plate, PrivacyPill, reasonIcon } from '../components/brand';

export default function ReplyPage() {
  usePageTitle('Reply to parking alert · ParkPing');

  const [searchParams] = useSearchParams();
  const params = useParams<{ replyToken?: string }>();
  const alertIdParam = searchParams.get('alertId')?.trim() ?? '';
  // Notification links use `/reply?alertId=...&token=...`; `/reply/:replyToken` is also supported.
  const replyToken = params.replyToken?.trim() || searchParams.get('token')?.trim() || '';

  const { token: authToken } = useAuth();
  const { toast } = useToast();

  const [preview, setPreview] = useState<OwnerAlertReplyPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [sending, setSending] = useState<QuickReplyCode | null>(null);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [justReplied, setJustReplied] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState('');

  useEffect(() => {
    let cancelled = false;

    setPreview(null);
    setLoadError(null);
    setReplyError(null);
    setJustReplied(false);
    setCustomOpen(false);
    setCustomText('');

    if (!replyToken) {
      setLoading(false);
      setLoadError(
        'This reply link is missing its secret token. Open the full link from your Telegram or email notification.',
      );
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    api
      .getReplyPreview(replyToken)
      .then((response) => {
        if (cancelled) return;
        setPreview(response.alert);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(
          errorMessage(
            error,
            'This reply link is invalid or has expired. Open the latest link from your notification.',
          ),
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [replyToken]);

  const handleReply = async (code: QuickReplyCode) => {
    if (!preview || !replyToken || sending) return;
    if (alertIdParam && alertIdParam !== preview.id) {
      setReplyError('This reply link does not match the alert. Open the latest link from your notification.');
      return;
    }

    const trimmedCustom = customText.trim();
    if (code === 'custom' && !trimmedCustom) {
      setReplyError('Write a short reply before sending.');
      return;
    }

    setSending(code);
    setReplyError(null);
    try {
      const response = await api.replyToAlert(
        preview.id,
        {
          quickReplyCode: code,
          customReply: code === 'custom' ? trimmedCustom : undefined,
          ownerReplyToken: replyToken,
        },
        false,
      );
      setPreview((current) =>
        current
          ? {
              ...current,
              status: response.alert.status,
              quickReplyCode: response.alert.quickReplyCode,
              ownerReplyText: response.alert.ownerReplyText,
              repliedAt: response.alert.repliedAt,
            }
          : current,
      );
      setJustReplied(true);
      setCustomOpen(false);
      setCustomText('');
      toast('Reply sent! The scanner sees it live.', 'success');
    } catch (error: unknown) {
      setReplyError(errorMessage(error, 'Could not send your reply. Please try again.'));
    } finally {
      setSending(null);
    }
  };

  const meta = preview ? REASON_META[preview.reasonCode] : null;
  const ReasonIcon = preview ? reasonIcon(preview.reasonCode) : reasonIcon('other');
  const existingReply =
    preview?.ownerReplyText || quickReplyLabel(preview?.quickReplyCode ?? null);

  return (
    <div className="min-h-screen bg-cream">
      <div className="pointer-events-none fixed inset-0 grid-bg opacity-35" aria-hidden="true" />
      <div
        className="pointer-events-none fixed -right-24 top-10 h-72 w-72 rounded-full bg-lime/20 blur-3xl"
        aria-hidden="true"
      />

      <div className="container-page relative flex min-h-screen max-w-2xl flex-col py-5 sm:py-7">
        <header className="flex items-center justify-between gap-3">
          <Logo size="sm" />
          <PrivacyPill label="Private reply link" />
        </header>

        <main className="mt-6 flex-1">
          <div className="mx-auto max-w-lg">
            {loading ? (
              <LoadingPanel label="Loading parking alert…" />
            ) : loadError ? (
              <section className="rounded-4xl border border-ink/10 bg-white p-6 text-center shadow-card">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-coral-soft text-coral">
                  <AlertCircle className="h-6 w-6" aria-hidden="true" />
                </div>
                <h1 className="mt-4 font-display text-xl font-extrabold tracking-tight text-ink">
                  Could not load this alert
                </h1>
                <p className="mt-2 text-sm leading-6 text-ink-muted">{loadError}</p>
                <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
                  {authToken ? (
                    <Link to="/dashboard" className={buttonClasses('primary', 'md')}>
                      Open dashboard
                    </Link>
                  ) : (
                    <Link to="/login" className={buttonClasses('primary', 'md')}>
                      Owner login
                    </Link>
                  )}
                  <Link to="/" className={buttonClasses('secondary', 'md')}>
                    ParkPing home
                  </Link>
                </div>
              </section>
            ) : preview ? (
              <section className="rounded-4xl border border-ink/10 bg-white p-5 shadow-card sm:p-6">
                <div className="flex items-center justify-between gap-3">
                  <p className="eyebrow">Parking alert</p>
                  {preview.status === 'replied' ? (
                    <Badge tone="success" dot>
                      Replied
                    </Badge>
                  ) : (
                    <Badge tone="warning" dot>
                      Waiting for your reply
                    </Badge>
                  )}
                </div>

                <div className="mt-3 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h1 className="font-display text-2xl font-extrabold leading-tight tracking-tight text-ink">
                      {preview.vehicleLabel}
                    </h1>
                    <div className="mt-2">
                      <Plate value={preview.maskedPlate} size="sm" muted />
                    </div>
                  </div>
                  <span
                    className={cn(
                      'flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl',
                      meta?.urgent ? 'bg-coral-soft text-coral' : 'bg-mint-100 text-pine',
                    )}
                  >
                    <ReasonIcon className="h-5 w-5" aria-hidden="true" />
                  </span>
                </div>

                <div className="mt-4 rounded-2xl bg-cream p-4">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <p className="text-sm font-bold text-ink">{meta?.label ?? preview.reasonCode}</p>
                    {meta?.urgent ? <Badge tone="danger">Urgent</Badge> : null}
                    <span
                      className="ml-auto text-[11px] font-medium text-ink-muted"
                      title={formatDateTime(preview.createdAt)}
                    >
                      {timeAgo(preview.createdAt)}
                    </span>
                  </div>
                  {preview.message ? (
                    <blockquote className="mt-3 border-l-[3px] border-pine/40 pl-3 text-sm leading-6 text-ink-soft">
                      “{preview.message}”
                    </blockquote>
                  ) : null}
                  {preview.scannerHint ? (
                    <p className="mt-2 flex items-center gap-1.5 text-[11px] text-ink-muted">
                      <Smartphone className="h-3 w-3 shrink-0" aria-hidden="true" />
                      {preview.scannerHint}
                    </p>
                  ) : null}
                </div>

                {preview.status === 'replied' && existingReply ? (
                  <div className="mt-4 rounded-2xl border border-pine/15 bg-mint-50 p-4">
                    <div className="flex items-center gap-2 text-pine">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      <p className="text-[11px] font-bold uppercase tracking-[0.14em]">
                        {justReplied ? 'Reply sent' : 'Your current reply'}
                      </p>
                    </div>
                    <p className="mt-2 text-base font-bold leading-6 text-ink">{existingReply}</p>
                    {preview.repliedAt ? (
                      <p className="mt-1 text-[11px] text-ink-muted">
                        {formatDateTime(preview.repliedAt)}
                      </p>
                    ) : null}
                    <p className="mt-2 text-[11px] leading-5 text-ink-muted">
                      The scanner&apos;s page updates automatically — no app or phone call needed.
                    </p>
                  </div>
                ) : null}

                <div className="mt-5">
                  <h2 className="font-display text-base font-bold text-ink">
                    {preview.status === 'replied' ? 'Change your reply' : 'Reply in one tap'}
                  </h2>
                  <p className="mt-1 text-xs leading-5 text-ink-muted">
                    Pick a quick reply. It appears live on the scanner&apos;s phone.
                  </p>

                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {QUICK_REPLIES.map((reply) => {
                      const busy = sending === reply.code;
                      const selected = preview.quickReplyCode === reply.code;
                      return (
                        <button
                          key={reply.code}
                          type="button"
                          disabled={sending !== null}
                          onClick={() => void handleReply(reply.code)}
                          className={cn(
                            'flex items-center justify-between gap-2 rounded-2xl border px-4 py-3 text-left text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-55',
                            selected
                              ? 'border-pine bg-mint-50 text-pine'
                              : 'border-pine/20 bg-white text-pine hover:border-pine/45 hover:bg-mint-50',
                          )}
                        >
                          <span>{reply.label}</span>
                          {busy ? (
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                          ) : (
                            <Send className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-3">
                    {!customOpen ? (
                      <button
                        type="button"
                        disabled={sending !== null}
                        onClick={() => {
                          setCustomOpen(true);
                          setReplyError(null);
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-bold text-pine underline decoration-pine/30 underline-offset-4 transition hover:decoration-pine disabled:opacity-55"
                      >
                        <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                        Write a custom reply
                      </button>
                    ) : (
                      <div className="rounded-2xl border border-ink/10 bg-cream p-3">
                        <Field
                          label="Custom reply"
                          htmlFor="reply-custom"
                          hint={`${customText.length}/240 characters`}
                        >
                          <TextArea
                            id="reply-custom"
                            value={customText}
                            onChange={(event) => setCustomText(event.target.value)}
                            maxLength={240}
                            rows={3}
                            placeholder="e.g. In a meeting — moving in 10 minutes."
                            disabled={sending !== null}
                            autoFocus
                          />
                        </Field>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            leftIcon={Send}
                            loading={sending === 'custom'}
                            disabled={sending !== null || !customText.trim()}
                            onClick={() => void handleReply('custom')}
                          >
                            Send reply
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={sending !== null}
                            onClick={() => {
                              setCustomOpen(false);
                              setCustomText('');
                              setReplyError(null);
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>

                  {replyError ? (
                    <div
                      role="alert"
                      className="mt-3 rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-xs font-medium text-[#A83A24]"
                    >
                      {replyError}
                    </div>
                  ) : null}

                  <p className="mt-4 flex items-center justify-center gap-1.5 text-[11px] font-medium text-ink-muted">
                    <ShieldCheck className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
                    The scanner never sees your phone number or email.
                  </p>
                </div>
              </section>
            ) : null}
          </div>
        </main>

        <footer className="mt-8 text-center text-[11px] leading-5 text-ink-muted">
          <p className="flex items-center justify-center gap-1.5">
            <Lock className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
            Your phone number and email stay private.
          </p>
          <div className="mt-2 flex justify-center gap-4">
            <Link to="/" className="font-semibold text-pine hover:underline">
              ParkPing home
            </Link>
            {authToken ? (
              <Link to="/dashboard" className="font-semibold text-pine hover:underline">
                Open dashboard
              </Link>
            ) : (
              <Link to="/login" className="font-semibold text-pine hover:underline">
                Owner login
              </Link>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
