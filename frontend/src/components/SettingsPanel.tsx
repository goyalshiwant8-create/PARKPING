import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell,
  BellRing,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Key,
  LifeBuoy,
  Link2,
  LogOut,
  Mail,
  MessageCircle,
  RotateCw,
  Send,
  Share,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Unlink,
  User,
  type LucideIcon,
} from 'lucide-react';
import type { PushPublicKeyResponse, TelegramLinkCodeResponse } from '../lib/types';
import type { SupportCategory, UpdatePreferencesInput } from '../lib/api';
import { api, errorMessage, isApiError } from '../lib/api';
import { copyText, formatDate, formatDateTime } from '../lib/format';
import {
  disablePushAlerts,
  enablePushAlerts,
  getInAppBrowserName,
  getNotificationPermission,
  isPushEnabledForUser,
  isPushSupported,
  needsIOSInstall,
  rememberPushOwner,
} from '../lib/push';
import { useInstallPrompt } from '../hooks/useInstallPrompt';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { cn } from '../lib/cn';
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  SelectInput,
  TextArea,
  TextInput,
  Toggle,
} from './ui';

type PushPermissionState = NotificationPermission | 'unsupported';

const SUPPORT_CATEGORY_OPTIONS: Array<{ value: SupportCategory; label: string }> = [
  { value: 'bug', label: 'Bug / Error' },
  { value: 'qr_issue', label: 'QR / Scan issue' },
  { value: 'notifications', label: 'Push / Telegram / Email' },
  { value: 'account', label: 'Account / Login' },
  { value: 'other', label: 'Other' },
];

interface CollapsibleSectionProps {
  id: string;
  icon: ReactNode;
  title: string;
  badge?: ReactNode;
  summary?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

/**
 * Settings card that collapses on mobile so the key headers (Profile,
 * Phone push alerts, Telegram) all fit on one screen. Always open on desktop.
 */
function CollapsibleSection({
  id,
  icon,
  title,
  badge,
  summary,
  defaultOpen = false,
  children,
}: CollapsibleSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(query.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);

  const expanded = isDesktop || open;

  return (
    <section className="rounded-2xl border border-ink/10 bg-white p-3.5 shadow-card sm:rounded-3xl sm:p-5 lg:p-6">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => {
          if (isDesktop) return;
          setOpen((value) => !value);
        }}
        className="flex min-h-[44px] w-full items-center gap-2.5 text-left sm:gap-3"
      >
        {icon}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <span className="font-display text-[15px] font-bold leading-tight text-ink sm:text-lg">
              {title}
            </span>
            {badge}
          </span>
          {summary ? (
            <span className="mt-0.5 block truncate text-[11px] font-medium text-ink-muted lg:hidden">
              {summary}
            </span>
          ) : null}
        </span>
        <ChevronDown
          className={cn(
            'h-4 w-4 shrink-0 text-ink-muted transition-transform lg:hidden',
            expanded && 'rotate-180',
          )}
          aria-hidden="true"
        />
      </button>
      <div id={id} className={cn('mt-3 sm:mt-4 lg:mt-5', expanded ? 'block' : 'hidden')}>
        {children}
      </div>
    </section>
  );
}

function SectionIcon({
  tone,
  children,
}: {
  tone: 'mint' | 'lime' | 'sky' | 'cream';
  children: ReactNode;
}) {
  const tones = {
    mint: 'bg-mint-100 text-pine',
    lime: 'bg-lime/40 text-pine',
    sky: 'bg-sky-soft text-[#245E76]',
    cream: 'bg-cream text-ink-muted',
  } as const;
  return (
    <span
      className={cn(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl sm:h-10 sm:w-10 sm:rounded-2xl',
        tones[tone],
      )}
    >
      {children}
    </span>
  );
}

function GuideBox({
  title,
  tone = 'amber',
  children,
}: {
  title: string;
  tone?: 'amber' | 'coral' | 'mint';
  children: ReactNode;
}) {
  const tones = {
    amber: 'border-amber/25 bg-amber-soft/50',
    coral: 'border-coral/20 bg-coral-soft/50',
    mint: 'border-pine/15 bg-mint-50',
  } as const;
  return (
    <div className={cn('mt-3 rounded-2xl border p-2.5 sm:p-3', tones[tone])}>
      <p className="text-xs font-bold text-ink">{title}</p>
      <ol className="mt-2 space-y-1.5">{children}</ol>
    </div>
  );
}

function GuideStep({
  step,
  icon: Icon,
  children,
}: {
  step: number;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2 rounded-xl bg-white/85 px-2.5 py-2 text-[11px] leading-[1.45] text-ink-soft">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-pine text-[10px] font-bold text-cream">
        {step}
      </span>
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pine/80" aria-hidden="true" />
      <span className="min-w-0 flex-1">{children}</span>
    </li>
  );
}

function ToggleHint({
  tone = 'muted',
  children,
}: {
  tone?: 'muted' | 'warn' | 'ok';
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'mt-1 flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold leading-4',
        tone === 'warn' && 'bg-amber-soft text-[#8A5B0A]',
        tone === 'ok' && 'bg-mint-100 text-pine',
        tone === 'muted' && 'bg-white text-ink-muted ring-1 ring-ink/10',
      )}
    >
      {children}
    </span>
  );
}

export function SettingsPanel() {
  const { user, updateUser, signOut, refreshUser } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const install = useInstallPrompt();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [telegramChatId, setTelegramChatId] = useState('');
  const [notifyTelegram, setNotifyTelegram] = useState(false);
  const [notifyEmail, setNotifyEmail] = useState(false);
  const [notifyPush, setNotifyPush] = useState(true);
  const [notifyInApp, setNotifyInApp] = useState(true);

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [pushSupported, setPushSupported] = useState(true);
  const [pushConfig, setPushConfig] = useState<PushPublicKeyResponse | null>(null);
  const [pushConfigError, setPushConfigError] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState<'enabling' | 'disabling' | 'testing' | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushPermission, setPushPermission] = useState<PushPermissionState>(() =>
    getNotificationPermission(),
  );
  const userId = user?.id;

  const inAppBrowserName = useMemo(() => getInAppBrowserName(), []);
  const iosInstallNeeded = needsIOSInstall();

  const [linkCode, setLinkCode] = useState<TelegramLinkCodeResponse | null>(null);
  const [linking, setLinking] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [savingChatId, setSavingChatId] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const [supportCategory, setSupportCategory] = useState<SupportCategory>('bug');
  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [supportSubmitting, setSupportSubmitting] = useState(false);
  const [supportError, setSupportError] = useState<string | null>(null);
  const [supportReceipt, setSupportReceipt] = useState<{
    reportId: string;
    createdAt: string;
  } | null>(null);

  // Once the owner taps "Open Telegram" and starts the bot, poll/refresh so the
  // Linked badge updates without a manual page reload.
  useEffect(() => {
    if (!linkCode || user?.telegramLinked) return;
    const sync = () => {
      if (!document.hidden) void refreshUser();
    };
    const interval = window.setInterval(sync, 5000);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [linkCode, refreshUser, user?.telegramLinked]);

  // Detect Web Push capability, server VAPID config, and whether this device
  // already has an active subscription for the signed-in owner.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const supported = isPushSupported();
    setPushSupported(supported);
    setPushPermission(getNotificationPermission());

    void api
      .getPushPublicKey()
      .then((response) => {
        if (cancelled) return;
        setPushConfig(response);
        setPushConfigError(false);
      })
      .catch(() => {
        if (cancelled) return;
        setPushConfig({ configured: false, publicKey: null });
        setPushConfigError(true);
      });

    if (supported) {
      void isPushEnabledForUser(userId).then((enabled) => {
        if (!cancelled) setPushEnabled(enabled);
      });
    } else {
      setPushEnabled(false);
    }

    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Returning from browser site settings or the home-screen app should refresh
  // permission + subscription state without a manual reload.
  useEffect(() => {
    if (!userId || !isPushSupported()) return;
    const sync = () => {
      setPushPermission(getNotificationPermission());
      if (document.hidden) return;
      void isPushEnabledForUser(userId).then(setPushEnabled);
    };
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [userId]);

  const [logoutOpen, setLogoutOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (!user) return;
    setName(user.name);
    setEmail(user.email ?? '');
    setTelegramChatId('');
    setNotifyTelegram(user.notifyTelegram);
    setNotifyEmail(user.notifyEmail);
    setNotifyPush(user.notifyPush);
    setNotifyInApp(user.notifyInApp);
  }, [user]);

  const handleSave = async () => {
    if (!name.trim() || name.trim().length < 2) {
      setFormError('Your name needs at least 2 characters.');
      return;
    }

    const trimmedEmail = email.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('Enter a valid email address, or leave it blank.');
      return;
    }

    const trimmedTelegramChatId = telegramChatId.trim();
    if (trimmedTelegramChatId && !/^-?\d{4,20}$/.test(trimmedTelegramChatId)) {
      setFormError('Telegram Chat ID must be numeric (4–20 digits).');
      return;
    }

    const payload: UpdatePreferencesInput = {
      name: name.trim(),
      notifyTelegram,
      notifyEmail,
      notifyPush,
      notifyInApp,
    };
    if (trimmedEmail) payload.email = trimmedEmail;
    else if (user?.email) payload.email = null;
    if (trimmedTelegramChatId) payload.telegramChatId = trimmedTelegramChatId;

    setSaving(true);
    setFormError(null);
    try {
      const response = await api.updatePreferences(payload);
      updateUser(response.user);
      setTelegramChatId('');
      toast('Notification preferences saved.', 'success');
    } catch (error) {
      setFormError(errorMessage(error, 'Could not save your preferences.'));
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateLinkCode = async () => {
    setLinking(true);
    setLinkError(null);
    try {
      const response = await api.telegramLinkCode();
      setLinkCode(response);
      toast('Telegram link code generated.', 'success');
    } catch (error) {
      setLinkError(errorMessage(error, 'Could not generate a Telegram link code.'));
    } finally {
      setLinking(false);
    }
  };

  const handleCopyCode = async () => {
    if (!linkCode) return;
    const copied = await copyText(linkCode.linkCode);
    toast(copied ? 'Link code copied.' : 'Could not copy the code.', copied ? 'success' : 'error');
  };

  const handleCopyLink = async () => {
    const copied = await copyText(window.location.href);
    toast(
      copied ? 'Link copied. Paste it in Chrome to continue.' : 'Could not copy the link.',
      copied ? 'success' : 'error',
    );
  };

  const handleInstallApp = async () => {
    const accepted = await install.promptInstall();
    if (accepted) toast('ParkPing installed! Open it from your home screen.', 'success');
  };

  const handleSaveManualChatId = async () => {
    const trimmed = telegramChatId.trim();
    if (!/^-?\d{4,20}$/.test(trimmed)) {
      setLinkError('Enter a valid numeric Telegram Chat ID (4–20 digits).');
      return;
    }
    setSavingChatId(true);
    setLinkError(null);
    try {
      const response = await api.updatePreferences({
        telegramChatId: trimmed,
        notifyTelegram: true,
      });
      updateUser(response.user);
      setTelegramChatId('');
      setLinkCode(null);
      toast('Telegram linked using your Chat ID!', 'success');
    } catch (error) {
      setLinkError(errorMessage(error, 'Could not save Telegram Chat ID.'));
    } finally {
      setSavingChatId(false);
    }
  };

  const handleUnlinkTelegram = async () => {
    setUnlinking(true);
    setLinkError(null);
    try {
      const response = await api.updatePreferences({
        telegramChatId: null,
        notifyTelegram: false,
      });
      updateUser(response.user);
      setLinkCode(null);
      setTelegramChatId('');
      toast('Telegram unlinked.', 'success');
    } catch (error) {
      setLinkError(errorMessage(error, 'Could not unlink Telegram.'));
    } finally {
      setUnlinking(false);
    }
  };

  const handleEnablePush = async () => {
    if (!user) return;
    setPushBusy('enabling');
    setPushError(null);
    try {
      await enablePushAlerts();
      rememberPushOwner(user.id);
      setPushEnabled(true);
      setPushPermission(getNotificationPermission());
      if (!user.notifyPush) {
        try {
          const response = await api.updatePreferences({ notifyPush: true });
          updateUser(response.user);
          setNotifyPush(true);
        } catch {
          /* Subscription is stored; the owner can still flip the toggle and save. */
        }
      }
      toast('Phone push alerts enabled on this device!', 'success');
    } catch (error) {
      setPushPermission(getNotificationPermission());
      setPushError(errorMessage(error, 'Could not enable push alerts on this device.'));
    } finally {
      setPushBusy(null);
    }
  };

  const handleDisablePush = async () => {
    setPushBusy('disabling');
    setPushError(null);
    try {
      await disablePushAlerts();
      setPushEnabled(false);
      setPushPermission(getNotificationPermission());
      toast('Push alerts disabled on this device.', 'success');
    } catch (error) {
      setPushError(errorMessage(error, 'Could not disable push alerts on this device.'));
    } finally {
      setPushBusy(null);
    }
  };

  const handleTestPush = async () => {
    setPushBusy('testing');
    setPushError(null);
    try {
      const result = await api.testPush();
      if (result.sent > 0) {
        toast('Test alert sent — check your lock screen!', 'success');
        return;
      }
      if (result.removed > 0) {
        // The push service reported this subscription as expired and the server pruned it.
        rememberPushOwner(null);
        setPushEnabled(false);
        setPushError(
          'This device’s push subscription expired. Tap “Enable push alerts” to reconnect it.',
        );
        return;
      }
      setPushError('The test alert could not be delivered right now. Please try again in a moment.');
    } catch (error) {
      if (isApiError(error) && error.code === 'NO_PUSH_SUBSCRIPTIONS') {
        rememberPushOwner(null);
        setPushEnabled(false);
        setPushError(
          'No saved push device was found for this account. Tap “Enable push alerts” to reconnect this device.',
        );
        return;
      }
      setPushError(errorMessage(error, 'Could not send a test push alert.'));
    } finally {
      setPushBusy(null);
    }
  };

  const handleSubmitSupportReport = async () => {
    const trimmedSubject = supportSubject.trim();
    const trimmedMessage = supportMessage.trim();

    if (trimmedSubject.length < 3) {
      setSupportError('Please add a short subject (at least 3 characters).');
      return;
    }
    if (trimmedSubject.length > 100) {
      setSupportError('Subject must be 100 characters or fewer.');
      return;
    }
    if (trimmedMessage.length < 10) {
      setSupportError('Please describe the problem in at least 10 characters.');
      return;
    }
    if (trimmedMessage.length > 1500) {
      setSupportError('Description must be 1500 characters or fewer.');
      return;
    }

    const pageUrl =
      typeof window !== 'undefined' ? window.location.href.slice(0, 300) : undefined;

    setSupportSubmitting(true);
    setSupportError(null);
    setSupportReceipt(null);
    try {
      const response = await api.submitSupportReport({
        category: supportCategory,
        subject: trimmedSubject,
        message: trimmedMessage,
        ...(pageUrl ? { pageUrl } : {}),
      });
      setSupportReceipt({ reportId: response.reportId, createdAt: response.createdAt });
      setSupportSubject('');
      setSupportMessage('');
      setSupportCategory('bug');
    } catch (error) {
      if (isApiError(error) && error.status === 429) {
        const waitSeconds = error.retryAfterSeconds;
        const waitMinutes = waitSeconds ? Math.max(1, Math.ceil(waitSeconds / 60)) : null;
        setSupportError(
          waitMinutes
            ? `You have sent several reports recently. Please try again in about ${waitMinutes} minute${
                waitMinutes === 1 ? '' : 's'
              }.`
            : 'You have sent several reports recently. Please wait a bit before sending another one.',
        );
      } else {
        setSupportError(errorMessage(error, 'Could not send your report. Please try again.'));
      }
    } finally {
      setSupportSubmitting(false);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    await signOut();
    setLoggingOut(false);
    setLogoutOpen(false);
    navigate('/');
  };

  if (!user) {
    return (
      <div className="rounded-3xl border border-ink/10 bg-white p-8 text-center">
        <p className="text-sm font-medium text-ink-muted">
          We could not load your profile. Please refresh the page or log in again.
        </p>
      </div>
    );
  }

  const emailMissing = !email.trim();
  const supportAccountLabel =
    user.email || (user.phone.startsWith('email:') ? user.name : user.phone);
  const installDescription = install.installed
    ? 'ParkPing is installed on this device. Open it from your home screen.'
    : inAppBrowserName
      ? 'Open this page in Chrome or Edge to install the app and enable lock-screen alerts.'
      : iosInstallNeeded
        ? 'On iPhone/iPad, tap Share → Add to Home Screen to install.'
        : install.canInstall
          ? 'Add ParkPing to your home screen for one-tap lock-screen alerts.'
          : 'Use your browser menu (⋮ → Install app / Add to Home screen) to install.';

  const showEnablePushAction =
    !pushEnabled &&
    pushSupported &&
    !inAppBrowserName &&
    !iosInstallNeeded &&
    pushPermission !== 'denied';

  return (
    <div className="grid gap-3 sm:gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(300px,0.8fr)]">
      <div className="space-y-3 sm:space-y-5">
        <CollapsibleSection
          id="settings-profile-body"
          icon={
            <SectionIcon tone="mint">
              <Bell className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            </SectionIcon>
          }
          title="Profile & notifications"
          summary={
            [
              user.telegramLinked ? 'Telegram linked' : 'Telegram not linked',
              pushEnabled ? 'Push on' : 'Push off',
            ].join(' · ')
          }
          defaultOpen={false}
        >
          <p className="text-[11px] leading-5 text-ink-muted sm:text-xs">
            These details stay private. They are never shown on your QR or scan page.
          </p>

          <div className="mt-3 grid gap-3 sm:mt-5 sm:grid-cols-2 sm:gap-4">
            <Field label="Your name" htmlFor="settings-name">
              <TextInput
                id="settings-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                autoComplete="name"
              />
            </Field>
            <Field
              label="Email"
              htmlFor="settings-email"
              optional
              hint="Used for email alerts, never shown publicly."
            >
              <TextInput
                id="settings-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
              />
            </Field>
          </div>

          <div className="mt-3 space-y-3 rounded-2xl border border-ink/10 bg-cream p-3 sm:mt-5 sm:space-y-4 sm:p-4">
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-ink-muted">
              Alert channels
            </p>
            <Toggle
              checked={notifyInApp}
              onChange={setNotifyInApp}
              label="In-app inbox"
              description="Always the safest fallback. Your alerts appear in this dashboard."
            />
            <div className="h-px bg-ink/[0.07]" />
            <Toggle
              checked={notifyTelegram}
              onChange={setNotifyTelegram}
              label="Telegram alerts"
              description={
                <>
                  {user.telegramLinked
                    ? notifyTelegram
                      ? 'Linked and active. Quick replies can be sent straight from the notification.'
                      : 'Telegram is linked. Turn this on to receive alerts there.'
                    : 'Link Telegram below first to receive alerts there.'}
                  {!user.telegramLinked ? (
                    <ToggleHint tone={notifyTelegram ? 'warn' : 'muted'}>
                      {notifyTelegram
                        ? 'Not linked yet — link below to activate'
                        : 'Not linked yet'}
                    </ToggleHint>
                  ) : null}
                </>
              }
            />
            <div className="h-px bg-ink/[0.07]" />
            <Toggle
              checked={notifyEmail}
              onChange={setNotifyEmail}
              label="Email alerts"
              description={
                <>
                  {emailMissing
                    ? 'Add an email above to receive email alerts.'
                    : 'We will email you when someone scans your QR.'}
                  {notifyEmail && emailMissing ? (
                    <ToggleHint tone="warn">Email address missing</ToggleHint>
                  ) : null}
                </>
              }
            />
            <div className="h-px bg-ink/[0.07]" />
            <Toggle
              checked={notifyPush}
              onChange={setNotifyPush}
              label="Phone push alerts (free)"
              description={
                <>
                  {pushEnabled
                    ? 'On for this device. Lock-screen alerts arrive even when ParkPing is closed.'
                    : 'Off on this device. Use Phone push alerts below to enable it.'}
                  {!pushEnabled ? (
                    <ToggleHint tone={notifyPush ? 'warn' : 'muted'}>
                      {notifyPush ? 'Not enabled on this device yet' : 'Not enabled on this device'}
                    </ToggleHint>
                  ) : null}
                </>
              }
            />
          </div>

          {formError ? (
            <div className="mt-3 rounded-2xl border border-coral/20 bg-coral-soft px-3.5 py-2.5 text-xs font-medium text-[#A83A24] sm:mt-4 sm:px-4 sm:py-3 sm:text-sm">
              {formError}
            </div>
          ) : null}

          <div className="mt-3 flex flex-col-reverse gap-2.5 sm:mt-5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
              <ShieldCheck className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
              Private contact details
            </p>
            <Button
              onClick={handleSave}
              loading={saving}
              className="w-full sm:w-auto"
            >
              Save preferences
            </Button>
          </div>
        </CollapsibleSection>

        <CollapsibleSection
          id="settings-push-body"
          icon={
            <SectionIcon tone="lime">
              <BellRing className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            </SectionIcon>
          }
          title="Phone push alerts (Free)"
          badge={
            pushEnabled ? (
              <Badge tone="success" dot>
                Enabled
              </Badge>
            ) : (
              <Badge tone="neutral">Not enabled</Badge>
            )
          }
          summary={
            inAppBrowserName
              ? `Open in Chrome from ${inAppBrowserName}`
              : iosInstallNeeded
                ? 'Add to Home Screen on iPhone first'
                : pushPermission === 'denied'
                  ? 'Notifications blocked — 3-step fix'
                  : pushEnabled
                    ? 'Enabled on this device'
                    : '100% free lock-screen alerts'
          }
          defaultOpen
        >
          <p className="text-[11px] leading-5 text-ink-muted sm:text-xs">
            100% free forever lock-screen alerts, even when the browser is closed. Install
            ParkPing as an app straight from your browser — no app store needed.
          </p>

          {inAppBrowserName ? (
            <div className="mt-3 rounded-2xl border border-amber/25 bg-amber-soft/60 p-3">
              <div className="flex items-start gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/75 text-[#8A5B0A]">
                  <Smartphone className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-[#6F4707]">
                    You’re in {inAppBrowserName}
                  </p>
                  <p className="mt-1 text-[11px] leading-5 text-[#7A5009]">
                    Tap <strong>⋮ → Open in Chrome</strong> (or <strong>Install app</strong>) to
                    enable lock-screen alerts.
                  </p>
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={Copy}
                    className="mt-2.5 h-10 sm:h-9"
                    onClick={handleCopyLink}
                  >
                    Copy link
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {!inAppBrowserName && iosInstallNeeded ? (
            <GuideBox title="Enable push on iPhone / iPad (3 steps)" tone="amber">
              <GuideStep step={1} icon={Share}>
                Tap <strong>Share</strong> in Safari
              </GuideStep>
              <GuideStep step={2} icon={Smartphone}>
                Choose <strong>Add to Home Screen</strong>
              </GuideStep>
              <GuideStep step={3} icon={BellRing}>
                Open ParkPing from your Home Screen, then tap <strong>Enable push alerts</strong>
              </GuideStep>
            </GuideBox>
          ) : null}

          {!inAppBrowserName && !iosInstallNeeded && pushPermission === 'denied' ? (
            <>
              <GuideBox title="Notifications are blocked — fix in 3 steps" tone="coral">
                <GuideStep step={1} icon={SlidersHorizontal}>
                  Tap the <strong>sliders / lock icon</strong> next to the URL bar
                </GuideStep>
                <GuideStep step={2} icon={BellRing}>
                  Tap <strong>Permissions → Notifications → Allow</strong>
                </GuideStep>
                <GuideStep step={3} icon={RotateCw}>
                  <strong>Reload</strong> and tap <strong>“Enable push alerts”</strong>
                </GuideStep>
              </GuideBox>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={RotateCw}
                  className="h-10 sm:h-9"
                  onClick={() => window.location.reload()}
                >
                  Reload page
                </Button>
              </div>
            </>
          ) : null}

          {!inAppBrowserName && !iosInstallNeeded && !pushSupported ? (
            <p className="mt-3 rounded-2xl border border-ink/10 bg-cream/70 px-3.5 py-2.5 text-[11px] leading-5 text-ink-muted">
              This browser does not support Web Push. Try Chrome, Edge, or Firefox — or install
              ParkPing on your phone from your browser menu.
            </p>
          ) : null}

          {pushSupported && pushConfig && !pushConfig.configured ? (
            <div className="mt-3 rounded-2xl border border-ink/10 bg-cream/70 px-3.5 py-2.5 text-[11px] leading-5 text-ink-muted">
              Push alerts are not configured on the server yet. Add{' '}
              <code className="font-mono">VAPID_PUBLIC_KEY</code> and{' '}
              <code className="font-mono">VAPID_PRIVATE_KEY</code> to{' '}
              <code className="font-mono">backend/.env</code> (run{' '}
              <code className="font-mono">npx web-push generate-vapid-keys</code> once), then
              restart the backend.
            </div>
          ) : null}

          {pushConfigError ? (
            <p className="mt-3 text-xs font-medium text-coral">
              Could not check whether push alerts are configured on the server.
            </p>
          ) : null}

          {pushError ? (
            <p className="mt-3 rounded-2xl border border-coral/20 bg-coral-soft px-3 py-2 text-[11px] font-medium leading-5 text-[#A83A24]">
              {pushError}
            </p>
          ) : null}

          {pushEnabled ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                leftIcon={Send}
                loading={pushBusy === 'testing'}
                disabled={pushBusy !== null || !pushConfig?.configured}
                className="h-10 sm:h-9"
                onClick={handleTestPush}
              >
                Send test alert
              </Button>
              <Button
                variant="ghost"
                size="sm"
                leftIcon={Unlink}
                loading={pushBusy === 'disabling'}
                disabled={pushBusy !== null}
                className="h-10 text-coral hover:bg-coral-soft sm:h-9"
                onClick={handleDisablePush}
              >
                Disable on this device
              </Button>
              <span className="text-[11px] text-ink-muted">
                Alerts arrive on this device even when the browser is closed.
              </span>
            </div>
          ) : showEnablePushAction ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                leftIcon={BellRing}
                loading={pushBusy === 'enabling'}
                disabled={pushBusy !== null || !pushSupported || !pushConfig?.configured}
                className="h-10 sm:h-9"
                onClick={handleEnablePush}
              >
                Enable push alerts
              </Button>
              <span className="text-[11px] text-ink-muted">
                Free forever. No paid push service required.
              </span>
            </div>
          ) : null}
        </CollapsibleSection>

        <section className="rounded-2xl border border-ink/10 bg-white p-3.5 shadow-card sm:rounded-3xl sm:p-5">
          <div className="flex items-start gap-2.5 sm:gap-3">
            <SectionIcon tone="lime">
              <Download className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            </SectionIcon>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <h2 className="font-display text-[15px] font-bold leading-tight text-ink sm:text-lg">
                  Install ParkPing App
                </h2>
                {install.installed ? (
                  <Badge tone="success" dot>
                    App installed
                  </Badge>
                ) : null}
              </div>
              <p className="mt-0.5 text-[11px] leading-5 text-ink-muted sm:text-xs">
                {installDescription}
              </p>
              {!install.installed && (install.canInstall || inAppBrowserName) ? (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {install.canInstall ? (
                    <Button
                      variant="primary"
                      size="sm"
                      leftIcon={Download}
                      loading={install.prompting}
                      className="h-10 sm:h-9"
                      onClick={() => void handleInstallApp()}
                    >
                      Install ParkPing App
                    </Button>
                  ) : null}
                  {inAppBrowserName ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={Copy}
                      className="h-10 sm:h-9"
                      onClick={() => void handleCopyLink()}
                    >
                      Copy link
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </section>

        <CollapsibleSection
          id="settings-telegram-body"
          icon={
            <SectionIcon tone="sky">
              <Send className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            </SectionIcon>
          }
          title="Telegram quick replies"
          badge={
            user.telegramLinked ? (
              <Badge tone="success" dot>
                Linked
              </Badge>
            ) : (
              <Badge tone="neutral">Not linked</Badge>
            )
          }
          summary={
            user.telegramLinked
              ? 'Linked — quick replies ready'
              : 'Link your Telegram to get private alerts'
          }
          defaultOpen={false}
        >
          <p className="text-[11px] leading-5 text-ink-muted sm:text-xs">
            Get a private Telegram message when your car is pinged. Reply to the scanner in one
            tap without sharing your phone number.
          </p>

          {linkCode ? (
            <div className="mt-3 rounded-2xl border border-pine/15 bg-mint-50 p-3 sm:p-4">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-pine">
                Your link code
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="rounded-xl border border-pine/20 bg-white px-3.5 py-2 font-mono text-base font-bold tracking-[0.16em] text-ink sm:text-lg">
                  {linkCode.linkCode}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={Copy}
                  className="h-10 sm:h-9"
                  onClick={handleCopyCode}
                >
                  Copy
                </Button>
                {linkCode.deepLinkUrl ? (
                  <a
                    href={linkCode.deepLinkUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-pine px-3.5 text-xs font-semibold text-cream transition hover:bg-pine-dark sm:h-9"
                  >
                    Open Telegram
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
              <p className="mt-2 text-[11px] leading-5 text-ink-muted">
                {linkCode.botUsername
                  ? `Send this code to @${linkCode.botUsername.replace(/^@/, '')}. `
                  : 'Send this code to the ParkPing Telegram bot. '}
                Expires {formatDateTime(linkCode.expiresAt)}.
              </p>
            </div>
          ) : null}

          {linkError ? (
            <p className="mt-3 text-xs font-medium text-coral">{linkError}</p>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              variant={user.telegramLinked ? 'secondary' : 'primary'}
              size="sm"
              leftIcon={Link2}
              loading={linking}
              disabled={unlinking || savingChatId}
              className="h-10 sm:h-9"
              onClick={handleGenerateLinkCode}
            >
              {user.telegramLinked ? 'Generate a new link code' : 'Link Telegram'}
            </Button>
            {user.telegramLinked ? (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={Unlink}
                loading={unlinking}
                disabled={linking || savingChatId}
                className="h-10 text-coral hover:bg-coral-soft sm:h-9"
                onClick={handleUnlinkTelegram}
              >
                Unlink Telegram
              </Button>
            ) : null}
            <span className="text-[11px] text-ink-muted">
              Codes expire quickly for your security.
            </span>
          </div>

          <div className="mt-3 rounded-2xl border border-ink/10 bg-cream/70 p-3 sm:mt-4 sm:p-4">
            <Field
              label="Or link manually with Chat ID"
              htmlFor="settings-telegram-chat-id"
              hint="Send /start to your bot or @userinfobot on Telegram to get your numeric Chat ID."
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <TextInput
                  id="settings-telegram-chat-id"
                  inputMode="numeric"
                  value={telegramChatId}
                  onChange={(event) => setTelegramChatId(event.target.value)}
                  placeholder="e.g. 123456789"
                  maxLength={20}
                  disabled={savingChatId || unlinking}
                  className="flex-1 bg-white"
                />
                <Button
                  variant="secondary"
                  size="md"
                  loading={savingChatId}
                  disabled={savingChatId || unlinking || !telegramChatId.trim()}
                  onClick={handleSaveManualChatId}
                >
                  Save Chat ID
                </Button>
              </div>
            </Field>
          </div>
        </CollapsibleSection>
      </div>

      <div className="space-y-3 sm:space-y-5">
        <CollapsibleSection
          id="settings-account-body"
          icon={
            <SectionIcon tone="cream">
              <User className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            </SectionIcon>
          }
          title="Account"
          summary={`${user.name} · ${user.email || 'No email added'}`}
          defaultOpen={false}
        >
          <dl className="space-y-2.5 sm:space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-cream text-ink-muted sm:h-9 sm:w-9">
                <User className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <dt className="text-[10px] font-bold uppercase tracking-[0.14em] text-ink-muted">
                  Name
                </dt>
                <dd className="truncate text-sm font-semibold text-ink">{user.name}</dd>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-cream text-ink-muted sm:h-9 sm:w-9">
                <Smartphone className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <dt className="text-[10px] font-bold uppercase tracking-[0.14em] text-ink-muted">
                  Mobile
                </dt>
                <dd className="truncate font-mono text-sm font-semibold text-ink">
                  {user.phone.startsWith('email:') ? 'Not added' : user.phone}
                </dd>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-cream text-ink-muted sm:h-9 sm:w-9">
                <Mail className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <dt className="text-[10px] font-bold uppercase tracking-[0.14em] text-ink-muted">
                  Email
                </dt>
                <dd className="truncate text-sm font-semibold text-ink">
                  {user.email || 'Not added'}
                </dd>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-cream text-ink-muted sm:h-9 sm:w-9">
                <Key className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <dt className="text-[10px] font-bold uppercase tracking-[0.14em] text-ink-muted">
                  Member since
                </dt>
                <dd className="truncate text-sm font-semibold text-ink">
                  {formatDate(user.createdAt)}
                </dd>
              </div>
            </div>
          </dl>

          <div className="mt-3 rounded-2xl bg-cream p-3 sm:mt-5 sm:p-3.5">
            <p className="flex items-center gap-1.5 text-[11px] font-bold text-pine">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Your number is never public
            </p>
            <p className="mt-1 text-[11px] leading-5 text-ink-muted">
              Not on the QR card, not on the scan page, not in any scanner-facing response.
            </p>
          </div>

          <Button
            variant="ghost"
            fullWidth
            leftIcon={LogOut}
            className="mt-3 text-coral hover:bg-coral-soft sm:mt-4"
            onClick={() => setLogoutOpen(true)}
          >
            Log out
          </Button>
        </CollapsibleSection>

        <CollapsibleSection
          id="settings-support-body"
          icon={
            <SectionIcon tone="sky">
              <LifeBuoy className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
            </SectionIcon>
          }
          title="Report a problem"
          summary="Send feedback directly to the owner"
          defaultOpen={false}
        >
          <p className="text-[11px] leading-5 text-ink-muted sm:text-xs">
            Found a bug or something not working? Send a private report and we’ll look into it.
          </p>

          {supportReceipt ? (
            <div className="mt-3 flex items-start gap-2.5 rounded-2xl border border-pine/15 bg-mint-50 px-3.5 py-3">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-pine" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-ink">Report received — thank you!</p>
                <p className="mt-0.5 break-all text-[11px] leading-5 text-ink-muted">
                  Ticket ID:{' '}
                  <code className="font-mono font-semibold text-pine">
                    {supportReceipt.reportId}
                  </code>
                </p>
                <p className="mt-0.5 text-[11px] leading-5 text-ink-muted">
                  We’ll review it from your account. Keep this ticket ID for reference.
                </p>
              </div>
            </div>
          ) : null}

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Category" htmlFor="support-category">
              <SelectInput
                id="support-category"
                value={supportCategory}
                onChange={(event) => {
                  setSupportCategory(event.target.value as SupportCategory);
                  if (supportError) setSupportError(null);
                }}
                disabled={supportSubmitting}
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
                value={supportSubject}
                onChange={(event) => {
                  setSupportSubject(event.target.value);
                  if (supportError) setSupportError(null);
                }}
                placeholder="Short summary"
                maxLength={100}
                disabled={supportSubmitting}
              />
            </Field>
          </div>

          <Field
            className="mt-3"
            label={
              <>
                Description{' '}
                <span className="font-medium text-ink-muted">
                  ({supportMessage.length}/1500)
                </span>
              </>
            }
            htmlFor="support-message"
            hint="Include what you were doing and what went wrong."
          >
            <TextArea
              id="support-message"
              value={supportMessage}
              onChange={(event) => {
                setSupportMessage(event.target.value);
                if (supportError) setSupportError(null);
              }}
              placeholder="Tell us what happened…"
              maxLength={1500}
              rows={4}
              disabled={supportSubmitting}
              className="min-h-[108px] bg-white"
            />
          </Field>

          <div className="mt-3 flex items-start gap-2 rounded-2xl border border-ink/10 bg-cream/70 px-3 py-2.5 text-[11px] leading-5 text-ink-muted">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pine" aria-hidden="true" />
            <p>
              Sent from your account:{' '}
              <span className="font-semibold text-ink">{supportAccountLabel}</span>. Your current
              page URL and browser info are attached automatically.
            </p>
          </div>

          {supportError ? (
            <div
              role="alert"
              className="mt-3 rounded-2xl border border-coral/20 bg-coral-soft px-3.5 py-2.5 text-xs font-medium text-[#A83A24]"
            >
              {supportError}
            </div>
          ) : null}

          <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[11px] leading-5 text-ink-muted">
              Only the ParkPing owner can see your report.
            </p>
            <Button
              onClick={() => void handleSubmitSupportReport()}
              loading={supportSubmitting}
              disabled={supportSubmitting}
              leftIcon={Send}
              className="w-full sm:w-auto"
            >
              Send report
            </Button>
          </div>
        </CollapsibleSection>

        <section className="rounded-2xl border border-pine/15 bg-mint-50 p-3.5 sm:rounded-3xl sm:p-5">
          <div className="flex items-center gap-2">
            <MessageCircle className="h-4 w-4 text-pine" aria-hidden="true" />
            <h2 className="text-sm font-bold text-ink">How replies reach you</h2>
          </div>
          <ul className="mt-2.5 space-y-2 text-[11px] leading-5 text-ink-muted sm:mt-3 sm:space-y-2.5 sm:text-xs">
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pine" aria-hidden="true" />
              In-app alerts always work, even if Telegram or email is offline.
            </li>
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pine" aria-hidden="true" />
              Notification links contain a secret reply token, not your account password.
            </li>
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pine" aria-hidden="true" />
              You can pause any QR instantly from the Vehicles tab.
            </li>
          </ul>
        </section>
      </div>

      <ConfirmDialog
        open={logoutOpen}
        onClose={() => setLogoutOpen(false)}
        onConfirm={handleLogout}
        title="Log out of ParkPing?"
        description="Your vehicles and QR stickers stay active. You will need your email and password to sign back in."
        confirmLabel="Log out"
        cancelLabel="Stay logged in"
        tone="danger"
        loading={loggingOut}
      />
    </div>
  );
}
