import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell,
  BellRing,
  CheckCircle2,
  Copy,
  ExternalLink,
  Key,
  Link2,
  LogOut,
  Mail,
  MessageCircle,
  Send,
  ShieldCheck,
  Smartphone,
  Unlink,
  User,
} from 'lucide-react';
import type { PushPublicKeyResponse, TelegramLinkCodeResponse } from '../lib/types';
import type { UpdatePreferencesInput } from '../lib/api';
import { api, errorMessage, isApiError } from '../lib/api';
import { copyText, formatDate, formatDateTime } from '../lib/format';
import {
  disablePushAlerts,
  enablePushAlerts,
  isPushEnabledForUser,
  isPushSupported,
  needsIOSInstall,
  rememberPushOwner,
} from '../lib/push';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  TextInput,
  Toggle,
} from './ui';

export function SettingsPanel() {
  const { user, updateUser, signOut, refreshUser } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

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
  const userId = user?.id;

  const [linkCode, setLinkCode] = useState<TelegramLinkCodeResponse | null>(null);
  const [linking, setLinking] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [savingChatId, setSavingChatId] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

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

  const isIOSInstallNoteVisible = needsIOSInstall();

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

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(300px,0.8fr)]">
      <div className="space-y-5">
        <section className="rounded-3xl border border-ink/10 bg-white p-5 shadow-card sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-ink">Profile & notifications</h2>
              <p className="mt-1 text-xs leading-5 text-ink-muted">
                These details stay private. They are never shown on your QR or scan page.
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-mint-100 text-pine">
              <Bell className="h-5 w-5" aria-hidden="true" />
            </div>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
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

          <div className="mt-5 space-y-4 rounded-2xl border border-ink/10 bg-cream p-4">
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
                user.telegramLinked
                  ? 'Your Telegram is linked. Quick replies can be sent straight from the notification.'
                  : 'Link Telegram below first. You can still turn this on and link afterwards.'
              }
            />
            <div className="h-px bg-ink/[0.07]" />
            <Toggle
              checked={notifyEmail}
              onChange={setNotifyEmail}
              label="Email alerts"
              description={
                email.trim()
                  ? 'We will email you when someone scans your QR.'
                  : 'Add an email above to receive email alerts.'
              }
            />
            <div className="h-px bg-ink/[0.07]" />
            <Toggle
              checked={notifyPush}
              onChange={setNotifyPush}
              label="Phone push alerts (free)"
              description="Lock-screen alerts on this device, even when ParkPing is closed. Enable push below."
            />
          </div>

          {formError ? (
            <div className="mt-4 rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-sm font-medium text-[#A83A24]">
              {formError}
            </div>
          ) : null}

          <div className="mt-5 flex items-center justify-between gap-3">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
              <ShieldCheck className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
              Private contact details
            </p>
            <Button onClick={handleSave} loading={saving}>
              Save preferences
            </Button>
          </div>
        </section>

        <section className="rounded-3xl border border-ink/10 bg-white p-5 shadow-card sm:p-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-lime/40 text-pine">
              <BellRing className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold text-ink">
                  Phone push alerts (Free)
                </h2>
                {pushEnabled ? (
                  <Badge tone="success" dot>
                    Enabled
                  </Badge>
                ) : (
                  <Badge tone="neutral">Not enabled</Badge>
                )}
              </div>
              <p className="mt-1 text-xs leading-5 text-ink-muted">
                100% free forever lock-screen alerts, even when the browser is closed. Install
                ParkPing as an app straight from your browser — no app store needed.
              </p>

              {isIOSInstallNoteVisible ? (
                <div className="mt-4 rounded-2xl border border-amber/25 bg-amber-soft/70 px-3.5 py-3 text-[11px] leading-5 text-[#8A5B0A]">
                  On iPhone, tap <strong>Share → Add to Home Screen</strong> first to enable push
                  notifications.
                </div>
              ) : null}

              {!pushSupported ? (
                <p className="mt-3 text-xs leading-5 text-ink-muted">
                  This browser does not support Web Push. Try Chrome, Edge, or Firefox — or install
                  ParkPing on your phone from your browser menu.
                </p>
              ) : null}

              {pushSupported && pushConfig && !pushConfig.configured ? (
                <div className="mt-4 rounded-2xl border border-ink/10 bg-cream/70 px-3.5 py-3 text-[11px] leading-5 text-ink-muted">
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
                <p className="mt-3 text-xs font-medium text-coral">{pushError}</p>
              ) : null}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                {pushEnabled ? (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={Send}
                      loading={pushBusy === 'testing'}
                      disabled={pushBusy !== null || !pushConfig?.configured}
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
                      className="text-coral hover:bg-coral-soft"
                      onClick={handleDisablePush}
                    >
                      Disable on this device
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    leftIcon={BellRing}
                    loading={pushBusy === 'enabling'}
                    disabled={
                      pushBusy !== null ||
                      !pushSupported ||
                      isIOSInstallNoteVisible ||
                      !pushConfig?.configured
                    }
                    onClick={handleEnablePush}
                  >
                    Enable push alerts
                  </Button>
                )}
                <span className="text-[11px] text-ink-muted">
                  {pushEnabled
                    ? 'Alerts arrive on this device even when the browser is closed.'
                    : 'Free forever. No paid push service required.'}
                </span>
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-3xl border border-ink/10 bg-white p-5 shadow-card sm:p-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-soft text-[#245E76]">
              <Send className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold text-ink">Telegram quick replies</h2>
                {user.telegramLinked ? (
                  <Badge tone="success" dot>
                    Linked
                  </Badge>
                ) : (
                  <Badge tone="neutral">Not linked</Badge>
                )}
              </div>
              <p className="mt-1 text-xs leading-5 text-ink-muted">
                Get a private Telegram message when your car is pinged. Reply to the scanner in one
                tap without sharing your phone number.
              </p>

              {linkCode ? (
                <div className="mt-4 rounded-2xl border border-pine/15 bg-mint-50 p-4">
                  <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-pine">
                    Your link code
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="rounded-xl border border-pine/20 bg-white px-4 py-2 font-mono text-lg font-bold tracking-[0.16em] text-ink">
                      {linkCode.linkCode}
                    </span>
                    <Button variant="secondary" size="sm" leftIcon={Copy} onClick={handleCopyCode}>
                      Copy
                    </Button>
                    {linkCode.deepLinkUrl ? (
                      <a
                        href={linkCode.deepLinkUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-9 items-center gap-2 rounded-full bg-pine px-3.5 text-xs font-semibold text-cream transition hover:bg-pine-dark"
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

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button
                  variant={user.telegramLinked ? 'secondary' : 'primary'}
                  size="sm"
                  leftIcon={Link2}
                  loading={linking}
                  disabled={unlinking || savingChatId}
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
                    className="text-coral hover:bg-coral-soft"
                    onClick={handleUnlinkTelegram}
                  >
                    Unlink Telegram
                  </Button>
                ) : null}
                <span className="text-[11px] text-ink-muted">
                  Codes expire quickly for your security.
                </span>
              </div>

              <div className="mt-4 rounded-2xl border border-ink/10 bg-cream/70 p-4">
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
            </div>
          </div>
        </section>
      </div>

      <div className="space-y-5">
        <section className="rounded-3xl border border-ink/10 bg-white p-5 shadow-card">
          <h2 className="font-display text-lg font-bold text-ink">Account</h2>
          <dl className="mt-4 space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cream text-ink-muted">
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
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cream text-ink-muted">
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
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cream text-ink-muted">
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
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cream text-ink-muted">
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

          <div className="mt-5 rounded-2xl bg-cream p-3.5">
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
            className="mt-4 text-coral hover:bg-coral-soft"
            onClick={() => setLogoutOpen(true)}
          >
            Log out
          </Button>
        </section>

        <section className="rounded-3xl border border-pine/15 bg-mint-50 p-5">
          <div className="flex items-center gap-2">
            <MessageCircle className="h-4 w-4 text-pine" aria-hidden="true" />
            <h2 className="text-sm font-bold text-ink">How replies reach you</h2>
          </div>
          <ul className="mt-3 space-y-2.5 text-xs leading-5 text-ink-muted">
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
