import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  Bike,
  Car,
  CarFront,
  CircleHelp,
  Lightbulb,
  Lock,
  Menu,
  MessageSquare,
  PhoneCall,
  Truck,
  Wind,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { useAuth } from '../context/AuthContext';
import type { AlertReasonCode, VehicleType } from '../lib/types';
import { buttonClasses } from './ui';

/* ------------------------------------------------------------------ */
/* Logo                                                                */
/* ------------------------------------------------------------------ */

interface LogoProps {
  tone?: 'light' | 'dark';
  size?: 'sm' | 'md' | 'lg';
  to?: string | null;
  className?: string;
}

const LOGO_SIZE = {
  sm: { mark: 'h-8 w-8', text: 'text-lg', gap: 'gap-2' },
  md: { mark: 'h-9 w-9', text: 'text-xl', gap: 'gap-2.5' },
  lg: { mark: 'h-11 w-11', text: 'text-2xl', gap: 'gap-3' },
} as const;

export function Logo({ tone = 'light', size = 'md', to = '/', className }: LogoProps) {
  const sizes = LOGO_SIZE[size];
  const content = (
    <span className={cn('inline-flex items-center', sizes.gap, className)}>
      <svg
        viewBox="0 0 40 40"
        className={cn('shrink-0', sizes.mark)}
        role="img"
        aria-label="ParkPing logo"
      >
        <rect width="40" height="40" rx="11" fill={tone === 'light' ? '#0E5A43' : '#D9F27C'} />
        <rect
          x="8.5"
          y="8.5"
          width="9"
          height="9"
          rx="2"
          fill="none"
          stroke={tone === 'light' ? '#F7F5EF' : '#0E5A43'}
          strokeWidth="2.4"
        />
        <rect
          x="22.5"
          y="8.5"
          width="9"
          height="9"
          rx="2"
          fill="none"
          stroke={tone === 'light' ? '#F7F5EF' : '#0E5A43'}
          strokeWidth="2.4"
        />
        <rect
          x="8.5"
          y="22.5"
          width="9"
          height="9"
          rx="2"
          fill="none"
          stroke={tone === 'light' ? '#F7F5EF' : '#0E5A43'}
          strokeWidth="2.4"
        />
        <circle cx="28.5" cy="28.5" r="4" fill={tone === 'light' ? '#D9F27C' : '#E8674C'} />
      </svg>
      <span
        className={cn(
          'font-display font-extrabold tracking-[-0.03em]',
          sizes.text,
          tone === 'light' ? 'text-ink' : 'text-cream',
        )}
      >
        Park
        <span className={tone === 'light' ? 'text-pine' : 'text-lime'}>Ping</span>
      </span>
    </span>
  );

  if (!to) return content;
  return (
    <Link to={to} aria-label="ParkPing home" className="rounded-xl">
      {content}
    </Link>
  );
}

/* ------------------------------------------------------------------ */
/* Decorative QR pattern                                               */
/* ------------------------------------------------------------------ */

const QR_MODULES = 25;

function inFinderZone(x: number, y: number): boolean {
  return (
    (x < 8 && y < 8) ||
    (x >= QR_MODULES - 8 && y < 8) ||
    (x < 8 && y >= QR_MODULES - 8)
  );
}

interface QrPatternProps {
  className?: string;
  seed?: number;
}

export function QrPattern({ className, seed = 7 }: QrPatternProps) {
  const cells = useMemo(() => {
    let state = Math.max(1, Math.floor(seed)) % 2147483647;
    const result: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < QR_MODULES; y += 1) {
      for (let x = 0; x < QR_MODULES; x += 1) {
        if (inFinderZone(x, y)) continue;
        state = (state * 16807) % 2147483647;
        if (state % 100 < 46) result.push({ x, y });
      }
    }
    return result;
  }, [seed]);

  const finder = (x: number, y: number) => (
    <path
      key={`finder-${x}-${y}`}
      fillRule="evenodd"
      d={`M${x} ${y}h7v7h-7z M${x + 1} ${y + 1}h5v5h-5z M${x + 2} ${y + 2}h3v3h-3z`}
    />
  );

  return (
    <svg
      viewBox="-2 -2 29 29"
      className={className}
      fill="currentColor"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {finder(0, 0)}
      {finder(QR_MODULES - 7, 0)}
      {finder(0, QR_MODULES - 7)}
      {cells.map((cell) => (
        <rect key={`${cell.x}-${cell.y}`} x={cell.x} y={cell.y} width="1" height="1" />
      ))}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Plate + privacy pill                                                */
/* ------------------------------------------------------------------ */

interface PlateProps {
  value: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  muted?: boolean;
}

const PLATE_SIZE = {
  sm: 'px-2 py-1 text-[10px]',
  md: 'px-2.5 py-1.5 text-xs',
  lg: 'px-3.5 py-2 text-sm',
} as const;

export function Plate({ value, size = 'md', className, muted = false }: PlateProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 overflow-hidden rounded-lg border border-ink/15 bg-white font-mono font-semibold uppercase tracking-[0.12em] text-ink shadow-sm',
        muted && 'text-ink-muted',
        PLATE_SIZE[size],
        className,
      )}
    >
      <span className="h-3 w-1 shrink-0 rounded-[2px] bg-[#1B5FA8]" aria-hidden="true" />
      <span className="truncate">{value}</span>
    </span>
  );
}

export function PrivacyPill({ className, label = 'No phone number shared' }: { className?: string; label?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border border-pine/15 bg-mint-100/90 px-2.5 py-1 text-[11px] font-semibold text-pine',
        className,
      )}
    >
      <Lock className="h-3 w-3" aria-hidden="true" />
      {label}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Reason / vehicle icons                                              */
/* ------------------------------------------------------------------ */

const REASON_ICONS: Record<AlertReasonCode, LucideIcon> = {
  blocking_exit: Car,
  emergency: AlertTriangle,
  tow_warning: Truck,
  lights_on: Lightbulb,
  window_open: Wind,
  other: MessageSquare,
  voice_call: PhoneCall,
};

export function reasonIcon(code: AlertReasonCode): LucideIcon {
  return REASON_ICONS[code] ?? CircleHelp;
}

const VEHICLE_ICONS: Record<VehicleType, LucideIcon> = {
  car: Car,
  suv: CarFront,
  bike: Bike,
  scooter: Bike,
  other: CircleHelp,
};

export function vehicleIcon(type: VehicleType): LucideIcon {
  return VEHICLE_ICONS[type] ?? Car;
}

/* ------------------------------------------------------------------ */
/* Site header                                                         */
/* ------------------------------------------------------------------ */

interface SiteHeaderProps {
  showNav?: boolean;
  className?: string;
  actions?: ReactNode;
}

export function SiteHeader({ showNav: _showNav = false, className, actions }: SiteHeaderProps) {
  const { token } = useAuth();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  const authActions = actions ?? (
    <>
      {token ? (
        <>
          <Link to="/dashboard" className={buttonClasses('ghost', 'sm')}>
            Dashboard
          </Link>
          <Link to="/create" className={buttonClasses('primary', 'sm')}>
            New QR
          </Link>
        </>
      ) : (
        <Link to="/login" className={buttonClasses('primary', 'sm')}>
          Login
        </Link>
      )}
    </>
  );

  return (
    <header
      className={cn(
        'sticky top-0 z-50 border-b border-ink/[0.07] bg-cream/90 backdrop-blur-xl',
        className,
      )}
    >
      <div className="container-page flex h-16 items-center justify-between gap-4">
        <Logo />

        <div className="hidden items-center gap-2 sm:flex">{authActions}</div>

        <div className="flex items-center gap-2 sm:hidden">
          <Link
            to={token ? '/create' : '/login'}
            className={buttonClasses('primary', 'sm')}
          >
            {token ? 'New QR' : 'Login'}
          </Link>
          {token ? (
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              className="rounded-full p-2 text-ink transition hover:bg-ink/5"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          ) : null}
        </div>
      </div>

      {menuOpen && token ? (
        <div className="border-t border-ink/10 bg-cream px-5 pb-4 pt-3 sm:hidden">
          <div className="flex flex-col gap-2">
            <Link to="/dashboard" className={buttonClasses('secondary', 'md', true)}>
              Dashboard
            </Link>
            <Link to="/create" className={buttonClasses('primary', 'md', true)}>
              New QR
            </Link>
          </div>
        </div>
      ) : null}
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* Site footer                                                         */
/* ------------------------------------------------------------------ */

export function SiteFooter() {
  return (
    <footer className="border-t border-ink/10 bg-cream">
      <div className="container-page flex flex-col items-center justify-between gap-3 py-6 text-xs text-ink-muted sm:flex-row">
        <Logo size="sm" />
        <p className="flex items-center gap-1.5 font-medium">
          <Lock className="h-3.5 w-3.5 text-pine" aria-hidden="true" />
          No phone number shared on stickers.
        </p>
        <p>© {new Date().getFullYear()} ParkPing</p>
      </div>
    </footer>
  );
}
