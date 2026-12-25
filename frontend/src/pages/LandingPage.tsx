import { Link } from 'react-router-dom';
import { ArrowRight, Lock, Printer, QrCode, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePageTitle } from '../lib/usePageTitle';
import { SiteFooter, SiteHeader } from '../components/brand';
import { StickerCard } from '../components/StickerCard';
import { buttonClasses } from '../components/ui';

const STEPS = [
  {
    step: '01',
    icon: Lock,
    title: 'Login first',
    copy: 'Email & password.',
  },
  {
    step: '02',
    icon: QrCode,
    title: 'Add vehicle',
    copy: 'Plate, label & QR.',
  },
  {
    step: '03',
    icon: Printer,
    title: 'Print & stick',
    copy: 'PNG or PDF card.',
  },
];

export default function LandingPage() {
  usePageTitle('ParkPing — Private Parking QR');
  const { token } = useAuth();

  return (
    <div className="flex min-h-screen flex-col bg-cream">
      <SiteHeader />

      <main className="relative flex-1 overflow-hidden">
        <div
          className="pointer-events-none absolute inset-0 grid-bg opacity-45 [mask-image:linear-gradient(to_bottom,black,transparent_75%)]"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -right-28 -top-24 h-96 w-96 rounded-full bg-lime/30 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -left-28 top-40 h-96 w-96 rounded-full bg-mint-200/55 blur-3xl"
          aria-hidden="true"
        />

        <section className="container-page relative grid items-center gap-12 py-14 sm:py-20 lg:grid-cols-[1.08fr_0.92fr] lg:py-24">
          <div className="max-w-lg animate-fade-up">
            <span className="inline-flex items-center gap-2 rounded-full border border-pine/15 bg-white/90 py-1 pl-1.5 pr-3.5 text-[11px] font-bold uppercase tracking-[0.12em] text-pine shadow-sm backdrop-blur">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-lime text-ink">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
              </span>
              Privacy-first QR
            </span>

            <h1 className="mt-5 font-display text-[2.6rem] font-extrabold leading-[1.02] tracking-[-0.045em] text-ink sm:text-6xl">
              Parking QR.
              <br />
              <span className="relative inline-block text-pine">
                No phone shared.
                <span
                  aria-hidden="true"
                  className="absolute -bottom-1 left-0 h-2 w-full rounded-full bg-lime/80 -z-10"
                />
              </span>
            </h1>

            <p className="mt-5 max-w-md text-base leading-7 text-ink-muted">
              Scan to send an alert. Your number and email stay private.
            </p>

            <div className="mt-7 flex flex-col gap-2.5 sm:flex-row">
              {token ? (
                <>
                  <Link to="/create" className={buttonClasses('primary', 'lg')}>
                    Generate QR
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                  <Link to="/dashboard" className={buttonClasses('secondary', 'lg')}>
                    Dashboard
                  </Link>
                </>
              ) : (
                <Link to="/create" className={buttonClasses('primary', 'lg')}>
                  Generate Your QR
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              )}
            </div>
          </div>

          <div className="relative mx-auto w-full max-w-[330px] animate-fade-in sm:pb-14">
            <div
              className="pointer-events-none absolute -inset-6 rounded-full bg-lime/25 blur-3xl"
              aria-hidden="true"
            />
            <div className="relative rotate-[2deg] transition-transform duration-500 hover:rotate-0">
              <StickerCard
                vehicleLabel="White Swift Dzire"
                publicTag="PK-7K2M9A"
                maskedPlate="DL •••• 34"
              />
            </div>
            <div className="absolute bottom-0 left-1/2 hidden -translate-x-1/2 items-center gap-2 rounded-2xl border border-ink/10 bg-white/95 px-3 py-2 shadow-lift backdrop-blur sm:flex">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-mint-100 text-pine">
                <Lock className="h-3 w-3" aria-hidden="true" />
              </span>
              <span className="text-[11px] font-bold text-ink">0 details exposed</span>
            </div>
          </div>
        </section>

        <section className="container-page relative pb-14 sm:pb-20">
          <div className="grid gap-3 sm:grid-cols-3 sm:gap-4">
            {STEPS.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className="group flex items-center gap-4 rounded-3xl border border-ink/10 bg-white/90 p-5 shadow-card backdrop-blur transition-all duration-200 hover:-translate-y-0.5 hover:border-pine/20 hover:shadow-lift"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-mint-100 text-pine transition-colors group-hover:bg-pine group-hover:text-cream">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-pine/70">
                      Step {item.step}
                    </p>
                    <h2 className="font-display text-sm font-bold text-ink">{item.title}</h2>
                    <p className="text-xs text-ink-muted">{item.copy}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
