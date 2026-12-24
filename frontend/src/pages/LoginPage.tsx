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
  clearFirebaseSession,
  createEmailPasswordAccount,
  getVerifiedEmailIdToken,
  isFirebaseConfigured,
  resendVerificationEmail,
  sendPasswordReset,
  signInWithEmailPassword,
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
type EmailMode = 'login' | 'register';
type VerificationOrigin = 'login' | 'register';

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
    case 'auth/missing-email':
      return 'Enter your email address first.';
    case 'auth/user-not-found':
      return 'No account found for this email. Create one instead.';
    case 'auth/wrong-password':
      return 'Incorrect password. Try again or use "Forgot password?".';
    case 'auth/invalid-credential':
      return 'Incorrect email or password.';
    case 'auth/email-already-in-use':
      return 'An account already exists with this email. Try logging in or resetting your password.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 6 characters.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/quota-exceeded':
      return 'Daily email limit reached. Please try again later.';
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    case 'auth/operation-not-allowed':
      return 'Enable Email/Password sign-in in Firebase Console.';
    case 'auth/no-current-user':
      return 'Please log in again to resend the verification email.';
    case 'EMAIL_NOT_VERIFIED':
      return 'Email is not verified yet. Open the link we emailed you, then try again.';
    default:
      return errorMessage(err, 'Could not complete email sign-in.');
  }
}

export default function LoginPage() {
  usePageTitle('Login · ParkPing');

  const { token, user, signIn } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const [tab, setTab] = useState<AuthTab>('email');
  const [emailMode, setEmailMode] = useState<EmailMode>('login');

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');

  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);
  const [verificationOrigin, setVerificationOrigin] = useState<VerificationOrigin>('login');
  const [checkingVerification, setCheckingVerification] = useState(false);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const verificationCheckRef = useRef(false);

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

  const finishFirebaseLogin = useCallback(
    async (idToken: string, kind: VerificationOrigin) => {
      const response = await api.firebaseLogin(idToken);
      void clearFirebaseSession();
      setPendingVerificationEmail(null);
      setPassword('');
      setResetNotice(null);
      signIn(response.token, response.user);
      toast(
        kind === 'register'
          ? `Account created! Welcome, ${firstName(response.user.name)}!`
          : `Welcome back, ${firstName(response.user.name)}!`,
        'success',
      );
      navigate(getDestination('/dashboard'), { replace: true });
    },
    [getDestination, navigate, signIn, toast],
  );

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

  const handleEmailAuth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || checkingVerification) return;
    if (!isValidEmail(email)) {
      setError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }
    if (emailMode === 'register' && password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (!isFirebaseConfigured) {
      setError('Firebase keys missing in `.env`.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setResetNotice(null);
    const normalized = email.trim().toLowerCase();
    try {
      if (emailMode === 'register') {
        await createEmailPasswordAccount(normalized, password);
        setPendingVerificationEmail(normalized);
        setVerificationOrigin('register');
        toast('Account created! Check your email to verify.', 'success');
        return;
      }

      const result = await signInWithEmailPassword(normalized, password);
      if (!result.verified || !result.idToken) {
        setPendingVerificationEmail(normalized);
        setVerificationOrigin('login');
        return;
      }

      await finishFirebaseLogin(result.idToken, 'login');
    } catch (err) {
      setError(friendlyFirebaseError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleContinueAfterVerification = useCallback(async () => {
    if (verificationCheckRef.current) return;
    verificationCheckRef.current = true;
    setCheckingVerification(true);
    setError(null);
    try {
      const idToken = await getVerifiedEmailIdToken();
      if (!idToken) {
        setError(
          'Still not verified. Open the verification link in your email, then tap again.',
        );
        return;
      }
      await finishFirebaseLogin(idToken, verificationOrigin);
    } catch (err) {
      setError(friendlyFirebaseError(err));
    } finally {
      verificationCheckRef.current = false;
      setCheckingVerification(false);
    }
  }, [finishFirebaseLogin, verificationOrigin]);

  // Auto-check verification status while the user is on the pending screen.
  useEffect(() => {
    if (tab !== 'email' || !pendingVerificationEmail) return;
    let cancelled = false;

    const check = async () => {
      if (cancelled || verificationCheckRef.current) return;
      verificationCheckRef.current = true;
      try {
        const idToken = await getVerifiedEmailIdToken();
        if (cancelled || !idToken) return;
        await finishFirebaseLogin(idToken, verificationOrigin);
      } catch {
        /* Ignore transient poll failures; the manual button surfaces errors. */
      } finally {
        verificationCheckRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void check();
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [finishFirebaseLogin, pendingVerificationEmail, tab, verificationOrigin]);

  const handleResendVerification = async () => {
    if (resendingVerification || !pendingVerificationEmail) return;
    setResendingVerification(true);
    setError(null);
    try {
      await resendVerificationEmail();
      toast('Verification email sent again.', 'success');
    } catch (err) {
      setError(friendlyFirebaseError(err));
    } finally {
      setResendingVerification(false);
    }
  };

  const handleChangePendingEmail = () => {
    void clearFirebaseSession();
    setPendingVerificationEmail(null);
    setError(null);
    setPassword('');
  };

  const handlePasswordReset = async () => {
    if (submitting) return;
    if (!isValidEmail(email)) {
      setError('Enter your email address first, then click "Forgot password?".');
      return;
    }
    if (!isFirebaseConfigured) {
      setError('Firebase keys missing in `.env`.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setResetNotice(null);
    const normalized = email.trim().toLowerCase();
    try {
      await sendPasswordReset(normalized);
      setResetNotice(
        `Password reset email sent to ${normalized}. Check your inbox and spam.`,
      );
      toast('Password reset email sent.', 'success');
    } catch (err) {
      setError(friendlyFirebaseError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const switchTab = (next: AuthTab) => {
    setTab(next);
    setError(null);
    setResetNotice(null);
  };

  const switchEmailMode = (next: EmailMode) => {
    setEmailMode(next);
    setError(null);
    setResetNotice(null);
  };

  const isCreatingEmailAccount = tab === 'email' && emailMode === 'register' && !pendingVerificationEmail;
  const heading =
    tab === 'signup' || isCreatingEmailAccount ? 'Create account' : 'Welcome back';
  const subtitle =
    tab === 'signup'
      ? 'Sign up to generate your QR.'
      : tab === 'email' && pendingVerificationEmail
        ? 'Verify your email to finish.'
        : isCreatingEmailAccount
          ? 'Sign up with email and password.'
          : 'Login required before generating QR.';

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
                  {heading}
                </h1>
                <p className="text-xs text-ink-muted">{subtitle}</p>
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
                { id: 'email' as const, label: 'Email', icon: Mail },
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
                {pendingVerificationEmail ? (
                  <div className="space-y-4">
                    <div className="flex items-start gap-2.5 rounded-2xl border border-pine/20 bg-mint-50 p-4">
                      <CheckCircle2
                        className="mt-0.5 h-5 w-5 shrink-0 text-pine"
                        aria-hidden="true"
                      />
                      <div className="space-y-1">
                        <p className="text-sm font-bold text-ink">
                          {verificationOrigin === 'register'
                            ? 'Account created — verify your email'
                            : 'Verify your email to continue'}
                        </p>
                        <p className="text-xs leading-5 text-ink-muted">
                          {verificationOrigin === 'register' ? (
                            <>
                              We sent a verification link to{' '}
                              <strong className="text-ink">{pendingVerificationEmail}</strong>. Open
                              it, then tap “I&apos;ve verified — continue”.
                            </>
                          ) : (
                            <>
                              Your email{' '}
                              <strong className="text-ink">{pendingVerificationEmail}</strong> is not
                              verified yet. Open the verification link in your inbox (check spam
                              too), or resend it below.
                            </>
                          )}
                        </p>
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-pine">
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          Checking for verification automatically…
                        </p>
                      </div>
                    </div>

                    {error ? (
                      <div
                        role="alert"
                        className="rounded-2xl border border-coral/20 bg-coral-soft px-4 py-3 text-xs font-medium text-[#A83A24]"
                      >
                        {error}
                      </div>
                    ) : null}

                    <Button
                      type="button"
                      fullWidth
                      size="lg"
                      loading={checkingVerification}
                      disabled={resendingVerification}
                      onClick={() => void handleContinueAfterVerification()}
                      rightIcon={ArrowRight}
                    >
                      I&apos;ve verified — continue
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      fullWidth
                      loading={resendingVerification}
                      disabled={checkingVerification}
                      onClick={() => void handleResendVerification()}
                    >
                      Resend verification email
                    </Button>
                    <div className="text-center">
                      <button
                        type="button"
                        disabled={checkingVerification || resendingVerification}
                        onClick={handleChangePendingEmail}
                        className="text-xs font-semibold text-pine underline underline-offset-2 hover:text-pine-dark disabled:opacity-55"
                      >
                        Use a different email
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleEmailAuth} noValidate className="space-y-4">
                    {!isFirebaseConfigured ? (
                      <div className="flex items-start gap-2 rounded-2xl border border-amber-300/60 bg-amber-50 p-3 text-xs text-amber-900">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Firebase keys missing in `.env`.</span>
                      </div>
                    ) : null}

                    <div className="grid grid-cols-2 gap-1 rounded-2xl bg-cream p-1 ring-1 ring-inset ring-ink/[0.06]">
                      {[
                        { id: 'login' as const, label: 'Login' },
                        { id: 'register' as const, label: 'Create account' },
                      ].map((item) => {
                        const active = emailMode === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => switchEmailMode(item.id)}
                            disabled={submitting}
                            className={`rounded-xl px-2 py-2 text-xs font-bold transition-all duration-200 disabled:opacity-55 ${
                              active
                                ? 'bg-white text-pine shadow-sm ring-1 ring-ink/[0.06]'
                                : 'text-ink-muted hover:text-ink'
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>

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

                    <Field
                      label="Password"
                      htmlFor="email-password"
                      hint={
                        emailMode === 'register'
                          ? "We'll email you a verification link before your first login."
                          : undefined
                      }
                    >
                      <div className="relative">
                        <TextInput
                          id="email-password"
                          type={showPassword ? 'text' : 'password'}
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          placeholder={
                            emailMode === 'register' ? 'Min 6 characters' : 'Your password'
                          }
                          autoComplete={
                            emailMode === 'register' ? 'new-password' : 'current-password'
                          }
                          className="pr-12"
                          disabled={submitting}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-xl p-2 text-ink-muted transition hover:bg-ink/5 hover:text-ink"
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                        >
                          {showPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </Field>

                    {emailMode === 'login' ? (
                      <div className="-mt-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handlePasswordReset()}
                          disabled={submitting || !isFirebaseConfigured}
                          className="text-xs font-semibold text-pine underline underline-offset-2 hover:text-pine-dark disabled:opacity-55"
                        >
                          Forgot password?
                        </button>
                      </div>
                    ) : null}

                    {resetNotice ? (
                      <div
                        role="status"
                        className="rounded-2xl border border-pine/20 bg-mint-50 px-4 py-3 text-xs font-medium text-pine"
                      >
                        {resetNotice}
                      </div>
                    ) : null}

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
                      {emailMode === 'register' ? 'Create account' : 'Login'}
                    </Button>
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
