import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  Smartphone,
  UserPlus,
} from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import {
  checkIsEmailSignInLink,
  completeEmailSignInLink,
  extractHandoffCode,
  getStoredSignInEmail,
  isFirebaseConfigured,
  sendEmailSignInLink,
} from '../lib/firebase';
import { firstName, formatPhoneInput } from '../lib/format';
import { usePageTitle } from '../lib/usePageTitle';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { SiteHeader } from '../components/brand';
import { Button, Field, TextInput } from '../components/ui';

interface LoginLocationState {
  from?: string;
}

type AuthTab = 'email' | 'phone' | 'signup';

function isValidPhone(raw: string): boolean {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return false;
  const digits = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  return /^\d{10,15}$/.test(digits);
}

function isValidEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}

function friendlyFirebaseError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  switch (code) {
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/expired-action-code':
      return 'Link expired. Request a new one.';
    case 'auth/invalid-action-code':
      return 'Link invalid or already used.';
    case 'auth/unauthorized-domain':
    case 'auth/unauthorized-continue-uri':
      return 'Domain not authorized in Firebase Console.';
    case 'auth/operation-not-allowed':
      return 'Enable Email link sign-in in Firebase Console.';
    case 'auth/too-many-requests':
      return 'Too many requests. Wait a moment.';
    default:
      return errorMessage(err, 'Could not verify email link.');
  }
}

export default function LoginPage() {
  usePageTitle('Login · ParkPing');

  const { token, user, signIn } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const [tab, setTab] = useState<AuthTab>('email');

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [email, setEmail] = useState(() => getStoredSignInEmail() ?? '');
  const [linkSentTo, setLinkSentTo] = useState<string | null>(null);
  const [handoffCode, setHandoffCode] = useState<string | null>(null);
  const [pastedLink, setPastedLink] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [verifyingLink, setVerifyingLink] = useState(false);
  const [needsEmailConfirm, setNeedsEmailConfirm] = useState(false);
  const [crossDeviceVerified, setCrossDeviceVerified] = useState<{
    token: string;
    user: NonNullable<typeof user>;
  } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const verificationAttemptedRef = useRef(false);

  const getDestination = useCallback(
    (fallback = '/dashboard') => {
      const from = (location.state as LoginLocationState | null)?.from;
      return typeof from === 'string' &&
        from.startsWith('/') &&
        !from.startsWith('//') &&
        from !== '/login'
        ? from
        : fallback;
    },
    [location.state],
  );

  const finishFirebaseLinkVerification = useCallback(
    async (targetEmail: string, linkUrl = window.location.href) => {
      setVerifyingLink(true);
      setError(null);
      try {
        const extractedHandoff = extractHandoffCode(linkUrl);
        const isOpenedOnOtherDevice =
          Boolean(extractedHandoff) && !getStoredSignInEmail() && linkUrl === window.location.href;
        const idToken = await completeEmailSignInLink(targetEmail, linkUrl);
        const response = await api.firebaseLogin(idToken, extractedHandoff);
        setHandoffCode(null);

        if (isOpenedOnOtherDevice) {
          // Cross-device verification: show a clean "Verified!" card on the phone
          // instead of opening the full dashboard here. The waiting laptop logs in automatically.
          setNeedsEmailConfirm(false);
          setCrossDeviceVerified({ token: response.token, user: response.user });
          if (window.location.search) {
            window.history.replaceState({}, document.title, window.location.pathname);
          }
          toast('Verified! Check your laptop.', 'success');
          return;
        }

        signIn(response.token, response.user);
        toast(`Welcome back, ${firstName(response.user.name)}!`, 'success');
        navigate(getDestination('/dashboard'), { replace: true });
      } catch (err) {
        setError(friendlyFirebaseError(err));
        setNeedsEmailConfirm(false);
        if (window.location.search) {
          window.history.replaceState({}, document.title, window.location.pathname);
        }
      } finally {
        setVerifyingLink(false);
      }
    },
    [getDestination, navigate, signIn, toast],
  );

  useEffect(() => {
    if (verificationAttemptedRef.current) return;
    if (!checkIsEmailSignInLink(window.location.href)) return;

    verificationAttemptedRef.current = true;
    setTab('email');

    const storedEmail = getStoredSignInEmail();
    if (storedEmail) {
      void finishFirebaseLinkVerification(storedEmail);
    } else {
      setNeedsEmailConfirm(true);
    }
  }, [finishFirebaseLinkVerification]);

  const handlePhoneLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    if (!isValidPhone(phone)) {
      setError('Enter a valid mobile number.');
      return;
    }
    if (!password) {
      setError('Enter your password or PIN.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await api.login({ phone: phone.trim(), password });
      signIn(response.token, response.user);
      toast(`Welcome back, ${firstName(response.user.name)}!`, 'success');
      navigate(getDestination('/dashboard'), { replace: true });
    } catch (err) {
      setError(errorMessage(err, 'Invalid mobile number or password.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignUp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    if (name.trim().length < 2) {
      setError('Enter your name.');
      return;
    }
    if (!isValidPhone(phone)) {
      setError('Enter a valid mobile number (10–15 digits).');
      return;
    }
    if (email.trim() && !isValidEmail(email)) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 4) {
      setError('Password must be at least 4 characters.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await api.register({
        name: name.trim(),
        phone: phone.trim(),
        password,
        email: email.trim() || undefined,
      });
      signIn(response.token, response.user);
      toast('Account created! Now generate your QR.', 'success');
      navigate(getDestination('/create'), { replace: true });
    } catch (err) {
      setError(errorMessage(err, 'Could not create account.'));
    } finally {
      setSubmitting(false);
    }
  };

  // Poll cross-device handoff status so when the user verifies on their phone,
  // this laptop browser automatically logs in without touching anything.
  useEffect(() => {
    if (!handoffCode || !linkSentTo) return;
    let cancelled = false;

    const poll = async () => {
      try {
        const res = await api.checkHandoffStatus(handoffCode);
        if (cancelled) return;
        if (res.status === 'verified') {
          setHandoffCode(null);
          signIn(res.token, res.user);
          toast(`Verified on phone! Welcome, ${firstName(res.user.name)}.`, 'success');
          navigate(getDestination('/dashboard'), { replace: true });
        } else if (res.status === 'expired') {
          setHandoffCode(null);
        }
      } catch {
        /* ignore transient poll failures */
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [getDestination, handoffCode, linkSentTo, navigate, signIn, toast]);

  const handleSendEmailLink = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || verifyingLink) return;
    if (!isValidEmail(email)) {
      setError('Enter a valid email address.');
      return;
    }
    if (needsEmailConfirm) {
      await finishFirebaseLinkVerification(email);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const normalized = email.trim().toLowerCase();
      let newHandoff: string | null = null;
      try {
        const h = await api.startHandoff(normalized);
        newHandoff = h.handoffCode;
      } catch {
        /* fall back to standard link if handoff init fails */
      }
      await sendEmailSignInLink(normalized, newHandoff);
      setHandoffCode(newHandoff);
      setLinkSentTo(normalized);
      toast('Verification link sent.', 'success');
    } catch (err) {
      setError(friendlyFirebaseError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const switchTab = (next: AuthTab) => {
    setTab(next);
    setError(null);
  };

  return (
    <div className="flex min-h-screen flex-col bg-cream">
      <SiteHeader showNav={false} />

      <main className="relative flex flex-1 items-center justify-center overflow-hidden px-5 py-10 sm:py-14">
        <div
          className="pointer-events-none absolute inset-0 grid-bg opacity-40 [mask-image:radial-gradient(ellipse_at_center,black,transparent_75%)]"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -left-24 top-12 h-80 w-80 rounded-full bg-mint-200/60 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -right-24 bottom-8 h-80 w-80 rounded-full bg-lime/25 blur-3xl"
          aria-hidden="true"
        />

        <div className="relative w-full max-w-[420px] animate-fade-up">
          <section className="rounded-[2rem] border border-ink/10 bg-white/95 p-6 shadow-lift backdrop-blur sm:p-8">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-pine text-cream shadow-[0_10px_22px_-12px_rgba(14,90,67,0.85)]">
                <Lock className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink">
                  {tab === 'signup' ? 'Create account' : 'Welcome back'}
                </h1>
                <p className="text-xs text-ink-muted">
                  {tab === 'signup'
                    ? 'Sign up to generate your QR.'
                    : 'Login required before generating QR.'}
                </p>
              </div>
            </div>

            {token && user ? (
              <div className="mt-4 flex items-center justify-between gap-2 rounded-2xl border border-pine/15 bg-mint-50 px-3.5 py-2.5 text-xs text-ink-muted">
                <span>
                  Signed in as <strong className="text-ink">{firstName(user.name)}</strong>
                </span>
                <Link to="/create" className="font-bold text-pine underline underline-offset-2">
                  Generate QR
                </Link>
              </div>
            ) : null}

            <div
              role="tablist"
              aria-label="Auth method"
              className="mt-6 grid grid-cols-3 gap-1 rounded-2xl bg-cream p-1 ring-1 ring-inset ring-ink/[0.06]"
            >
              {[
                { id: 'email' as const, label: 'Email Link', icon: Mail },
                { id: 'phone' as const, label: 'Mobile', icon: Smartphone },
                { id: 'signup' as const, label: 'Sign up', icon: UserPlus },
              ].map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => switchTab(item.id)}
                    className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-xs font-bold transition-all duration-200 ${
                      active
                        ? 'bg-white text-pine shadow-sm ring-1 ring-ink/[0.06]'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {item.label}
                  </button>
                );
              })}
            </div>

            {tab === 'email' ? (
              <div className="mt-5">
                {crossDeviceVerified ? (
                  <div className="space-y-4 rounded-3xl border border-pine/20 bg-mint-50 p-6 text-center">
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-pine text-cream shadow-sm">
                      <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
                    </div>
                    <div>
                      <h2 className="font-display text-xl font-extrabold text-ink">Verified!</h2>
                      <p className="mt-1.5 text-xs leading-5 text-ink-muted">
                        Your laptop is logging in automatically right now. You can close this tab.
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      fullWidth
                      onClick={() => {
                        signIn(crossDeviceVerified.token, crossDeviceVerified.user);
                        navigate(getDestination('/dashboard'), { replace: true });
                      }}
                    >
                      Open Dashboard here instead
                    </Button>
                  </div>
                ) : verifyingLink ? (
                  <div className="flex flex-col items-center gap-2.5 rounded-2xl border border-pine/15 bg-mint-50 p-6 text-center">
                    <Loader2 className="h-6 w-6 animate-spin text-pine" aria-hidden="true" />
                    <p className="text-sm font-bold text-ink">Verifying email link…</p>
                  </div>
                ) : linkSentTo ? (
                  <div className="space-y-4">
                    <div className="flex items-start gap-2.5 rounded-2xl border border-pine/20 bg-mint-50 p-4">
                      <CheckCircle2
                        className="mt-0.5 h-5 w-5 shrink-0 text-pine"
                        aria-hidden="true"
                      />
                      <div className="space-y-1">
                        <p className="text-xs leading-5 text-ink-muted">
                          Link sent to <strong className="text-ink">{linkSentTo}</strong>. Open it
                          on your phone to verify and log in here automatically.
                        </p>
                        {handoffCode ? (
                          <p className="flex items-center gap-1.5 text-[11px] font-semibold text-pine">
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            Waiting for phone verification…
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!pastedLink.trim()) {
                          setError('Paste the link from your Gmail.');
                          return;
                        }
                        void finishFirebaseLinkVerification(linkSentTo, pastedLink.trim());
                      }}
                      className="space-y-2.5"
                    >
                      <TextInput
                        type="url"
                        value={pastedLink}
                        onChange={(e) => setPastedLink(e.target.value)}
                        placeholder="Paste Gmail link here (if white screen)"
                        disabled={submitting || verifyingLink}
                      />
                      <Button
                        type="submit"
                        fullWidth
                        loading={verifyingLink}
                        disabled={submitting || verifyingLink || !pastedLink.trim()}
                      >
                        Verify pasted link
                      </Button>
                    </form>
                    {error ? (
                      <div
                        role="alert"
                        className="rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-xs font-medium text-[#A83A24]"
                      >
                        {error}
                      </div>
                    ) : null}
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={submitting}
                        loading={submitting}
                        onClick={async () => {
                          setSubmitting(true);
                          setError(null);
                          try {
                            await sendEmailSignInLink(linkSentTo, handoffCode);
                            toast('Link sent again.', 'success');
                          } catch (err) {
                            setError(friendlyFirebaseError(err));
                          } finally {
                            setSubmitting(false);
                          }
                        }}
                      >
                        Resend
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setLinkSentTo(null);
                          setHandoffCode(null);
                          setPastedLink('');
                          setError(null);
                        }}
                      >
                        Change email
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleSendEmailLink} noValidate className="space-y-4">
                    {!isFirebaseConfigured ? (
                      <div className="flex items-start gap-2 rounded-2xl border border-amber-300/60 bg-amber-50 p-3 text-xs text-amber-900">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Firebase keys missing in `.env`.</span>
                      </div>
                    ) : null}

                    <Field label="Email address" htmlFor="login-email">
                      <TextInput
                        id="login-email"
                        type="email"
                        inputMode="email"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        placeholder="you@example.com"
                        autoComplete="email"
                        disabled={submitting}
                      />
                    </Field>

                    {error ? (
                      <div
                        role="alert"
                        className="rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-xs font-medium text-[#A83A24]"
                      >
                        {error}
                      </div>
                    ) : null}

                    <Button
                      type="submit"
                      fullWidth
                      size="lg"
                      loading={submitting}
                      disabled={submitting || !isFirebaseConfigured}
                      rightIcon={ArrowRight}
                    >
                      {needsEmailConfirm ? 'Verify & login' : 'Send login link'}
                    </Button>

                    {!needsEmailConfirm && isFirebaseConfigured ? (
                      <div className="pt-1 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            setShowPasteBox((v) => !v);
                            setError(null);
                          }}
                          className="text-xs font-semibold text-pine underline underline-offset-2 hover:text-pine-dark"
                        >
                          {showPasteBox
                            ? 'Hide paste link box'
                            : 'Already got Gmail link? Paste it here'}
                        </button>
                        {showPasteBox ? (
                          <div className="mt-3 space-y-2.5 text-left">
                            <TextInput
                              type="url"
                              value={pastedLink}
                              onChange={(e) => setPastedLink(e.target.value)}
                              placeholder="Paste full Gmail link here"
                              disabled={submitting || verifyingLink}
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              fullWidth
                              loading={verifyingLink}
                              disabled={submitting || verifyingLink || !pastedLink.trim()}
                              onClick={() => {
                                if (!isValidEmail(email)) {
                                  setError('Enter the same email address above first.');
                                  return;
                                }
                                void finishFirebaseLinkVerification(email, pastedLink.trim());
                              }}
                            >
                              Verify pasted link
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </form>
                )}
              </div>
            ) : tab === 'phone' ? (
              <form onSubmit={handlePhoneLogin} noValidate className="mt-5 space-y-4">
                <Field label="Mobile number" htmlFor="login-phone">
                  <TextInput
                    id="login-phone"
                    type="tel"
                    inputMode="tel"
                    value={phone}
                    onChange={(event) => setPhone(formatPhoneInput(event.target.value))}
                    placeholder="98765 43210"
                    autoComplete="tel"
                    disabled={submitting}
                  />
                </Field>

                <Field label="Password" htmlFor="login-password">
                  <div className="relative">
                    <TextInput
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="Your password"
                      autoComplete="current-password"
                      className="pr-12"
                      disabled={submitting}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-xl p-2 text-ink-muted transition hover:bg-ink/5 hover:text-ink"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </Field>

                {error ? (
                  <div
                    role="alert"
                    className="rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-xs font-medium text-[#A83A24]"
                  >
                    {error}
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
                  Login
                </Button>
              </form>
            ) : (
              <form onSubmit={handleSignUp} noValidate className="mt-5 space-y-3.5">
                <Field label="Name" htmlFor="signup-name">
                  <TextInput
                    id="signup-name"
                    type="text"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Your name"
                    autoComplete="name"
                    disabled={submitting}
                  />
                </Field>

                <Field label="Mobile number" htmlFor="signup-phone">
                  <TextInput
                    id="signup-phone"
                    type="tel"
                    inputMode="tel"
                    value={phone}
                    onChange={(event) => setPhone(formatPhoneInput(event.target.value))}
                    placeholder="98765 43210"
                    autoComplete="tel"
                    disabled={submitting}
                  />
                </Field>

                <Field label="Email" htmlFor="signup-email" optional>
                  <TextInput
                    id="signup-email"
                    type="email"
                    inputMode="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@example.com"
                    autoComplete="email"
                    disabled={submitting}
                  />
                </Field>

                <Field label="Password" htmlFor="signup-password">
                  <div className="relative">
                    <TextInput
                      id="signup-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="Min 4 characters"
                      autoComplete="new-password"
                      className="pr-12"
                      disabled={submitting}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-xl p-2 text-ink-muted transition hover:bg-ink/5 hover:text-ink"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </Field>

                {error ? (
                  <div
                    role="alert"
                    className="rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-xs font-medium text-[#A83A24]"
                  >
                    {error}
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
                  Create account
                </Button>
              </form>
            )}
          </section>

          <p className="mt-4 flex items-center justify-center gap-1.5 text-[11px] font-medium text-ink-muted">
            <ShieldCheck className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
            Number and email are never shown to scanners.
          </p>
        </div>
      </main>
    </div>
  );
}
