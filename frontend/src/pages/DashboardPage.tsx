import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  Car,
  CheckCircle2,
  Download,
  LifeBuoy,
  Pause,
  Plus,
  QrCode,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { CallIceServer, OwnerVehicle } from '../lib/types';
import { api, errorMessage, isApiError } from '../lib/api';
import { firstName, initials } from '../lib/format';
import { usePageTitle } from '../lib/usePageTitle';
import { cn } from '../lib/cn';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Badge, Button, ConfirmDialog, EmptyState } from '../components/ui';
import { Logo } from '../components/brand';
import { VehicleCard } from '../components/VehicleCard';
import { VehicleFormModal } from '../components/VehicleFormModal';
import { CardStudio } from '../components/CardStudio';
import { AlertsPanel } from '../components/AlertsPanel';
import { CallModal } from '../components/CallModal';
import { SettingsPanel } from '../components/SettingsPanel';
import { SupportReportCard } from '../components/SupportReportCard';
import { useInstallPrompt } from '../hooks/useInstallPrompt';

type Tab = 'vehicles' | 'alerts' | 'settings' | 'report';

interface NavItem {
  id: Tab;
  label: string;
  mobileLabel: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'vehicles', label: 'Vehicles', mobileLabel: 'Vehicles', icon: Car },
  { id: 'alerts', label: 'Alert inbox', mobileLabel: 'Alerts', icon: Bell },
  { id: 'settings', label: 'Settings', mobileLabel: 'Settings', icon: Settings },
  { id: 'report', label: 'Report a problem', mobileLabel: 'Report', icon: LifeBuoy },
];

interface ConfirmAction {
  kind: 'regenerate' | 'delete';
  vehicle: OwnerVehicle;
}

interface ActiveOwnerCall {
  roomId: string;
  token: string;
  alertId: string;
  vehicleLabel: string;
  iceServers?: CallIceServer[];
}

export default function DashboardPage() {
  usePageTitle('Dashboard · ParkPing');

  const { user, signOut } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const install = useInstallPrompt();
  const [searchParams, setSearchParams] = useSearchParams();

  const rawTab = searchParams.get('tab');
  const activeTab: Tab =
    rawTab === 'alerts' || rawTab === 'settings' || rawTab === 'report'
      ? rawTab
      : 'vehicles';
  const studioId = searchParams.get('studio');
  const showWelcome = searchParams.get('welcome') === '1';
  const deepLinkRoomId = searchParams.get('incomingCall');
  const deepLinkCallToken = searchParams.get('callToken');
  const deepLinkAlertId = searchParams.get('alertId');

  const [vehicles, setVehicles] = useState<OwnerVehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyVehicleId, setBusyVehicleId] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);

  const [studioOpen, setStudioOpen] = useState(false);
  const [studioVehicle, setStudioVehicle] = useState<OwnerVehicle | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [editingVehicle, setEditingVehicle] = useState<OwnerVehicle | null>(null);

  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [incomingCall, setIncomingCall] = useState<ActiveOwnerCall | null>(null);

  const upsertVehicle = useCallback((saved: OwnerVehicle) => {
    setVehicles((current) => {
      const exists = current.some((vehicle) => vehicle.id === saved.id);
      if (exists) return current.map((vehicle) => (vehicle.id === saved.id ? saved : vehicle));
      return [saved, ...current];
    });
  }, []);

  const loadVehicles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await api.getVehicles();
      setVehicles(response.vehicles);
    } catch (err) {
      if (isApiError(err) && err.status === 401) {
        await signOut();
        navigate('/login', { replace: true });
        return;
      }
      setError(errorMessage(err, 'Could not load your vehicles.'));
    } finally {
      setLoading(false);
    }
  }, [navigate, signOut]);

  useEffect(() => {
    void loadVehicles();
  }, [loadVehicles]);

  const refreshUnread = useCallback(async () => {
    try {
      const response = await api.getAlerts({ unreadOnly: true });
      setUnreadCount(response.alerts.filter((alert) => alert.status !== 'replied').length);
    } catch {
      /* The main load handles session errors; polling can fail silently. */
    }
  }, []);

  useEffect(() => {
    // While the alert inbox is open it polls itself and reports the unread count.
    if (activeTab === 'alerts') return;
    void refreshUnread();
    const interval = window.setInterval(() => {
      if (!document.hidden) void refreshUnread();
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [refreshUnread, activeTab]);

  // Deep-link support: /dashboard?studio=<id> from onboarding and the card studio.
  useEffect(() => {
    if (!studioId || vehicles.length === 0) return;
    const found = vehicles.find((vehicle) => vehicle.id === studioId);
    if (found) {
      setStudioVehicle(found);
      setStudioOpen(true);
    }
  }, [studioId, vehicles]);

  // Deep-link support: incoming call push notifications carry roomId + token.
  useEffect(() => {
    if (!deepLinkRoomId || !deepLinkCallToken) return;
    setIncomingCall((current) => {
      if (current?.roomId === deepLinkRoomId) return current;
      return {
        roomId: deepLinkRoomId,
        token: deepLinkCallToken,
        alertId: deepLinkAlertId ?? '',
        vehicleLabel: '',
      };
    });
  }, [deepLinkRoomId, deepLinkCallToken, deepLinkAlertId]);

  // Open Dashboard tabs detect ringing rooms by lightweight polling.
  useEffect(() => {
    if (!user?.id || incomingCall) return;
    let cancelled = false;
    const check = async () => {
      if (document.hidden) return;
      try {
        const response = await api.getIncomingCall();
        if (cancelled || !response.call) return;
        const call = response.call;
        setIncomingCall((current) => {
          if (current) return current;
          return {
            roomId: call.roomId,
            token: call.ownerToken,
            alertId: call.alertId,
            vehicleLabel: call.vehicleLabel,
            iceServers: call.iceServers,
          };
        });
      } catch {
        /* Polling failures never interrupt the dashboard. */
      }
    };
    void check();
    const interval = window.setInterval(() => void check(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [user?.id, incomingCall]);

  // Enrich deep-link calls with the vehicle label (and refreshed ICE servers).
  useEffect(() => {
    if (!incomingCall || incomingCall.vehicleLabel) return;
    let cancelled = false;
    const roomId = incomingCall.roomId;
    const alertId = incomingCall.alertId;

    const enrich = async () => {
      if (alertId) {
        try {
          const response = await api.getAlerts();
          if (cancelled) return;
          const found = response.alerts.find((alert) => alert.id === alertId);
          if (found) {
            setIncomingCall((current) =>
              current && current.roomId === roomId && !current.vehicleLabel
                ? { ...current, vehicleLabel: found.vehicleLabel }
                : current,
            );
          }
        } catch {
          /* Enrichment is best-effort; the call still works with the fallback label. */
        }
      }
      try {
        const response = await api.getIncomingCall();
        if (cancelled || !response.call || response.call.roomId !== roomId) return;
        const call = response.call;
        setIncomingCall((current) =>
          current && current.roomId === roomId
            ? {
                ...current,
                alertId: call.alertId,
                vehicleLabel: call.vehicleLabel,
                iceServers: call.iceServers,
              }
            : current,
        );
      } catch {
        /* Ignore; a missing room means the call already ended. */
      }
    };

    void enrich();
    return () => {
      cancelled = true;
    };
  }, [incomingCall]);

  const closeIncomingCall = () => {
    setIncomingCall(null);
    const next = new URLSearchParams(searchParams);
    next.delete('incomingCall');
    next.delete('callToken');
    next.delete('alertId');
    if (!next.get('tab')) next.set('tab', 'alerts');
    setSearchParams(next, { replace: true });
  };

  // Keep the open studio card in sync after pause / regenerate / photo updates.
  useEffect(() => {
    if (!studioVehicle) return;
    const current = vehicles.find((vehicle) => vehicle.id === studioVehicle.id);
    if (!current) {
      setStudioOpen(false);
      setStudioVehicle(null);
      return;
    }
    if (current !== studioVehicle) setStudioVehicle(current);
  }, [vehicles, studioVehicle]);

  const setTab = (tab: Tab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'vehicles') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  const closeStudio = () => {
    setStudioOpen(false);
    setStudioVehicle(null);
    const next = new URLSearchParams(searchParams);
    next.delete('studio');
    setSearchParams(next, { replace: true });
  };

  const dismissWelcome = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('welcome');
    setSearchParams(next, { replace: true });
  };

  const openAdd = () => {
    setFormMode('create');
    setEditingVehicle(null);
    setFormOpen(true);
  };

  const handleInstallApp = async () => {
    const accepted = await install.promptInstall();
    if (accepted) toast('ParkPing installed! Open it from your home screen.', 'success');
  };

  const showInstallBanner =
    install.canInstall && !install.installed && !install.bannerDismissed;

  const openEdit = (vehicle: OwnerVehicle) => {
    setFormMode('edit');
    setEditingVehicle(vehicle);
    setFormOpen(true);
  };

  const handleVehicleSaved = (saved: OwnerVehicle) => {
    upsertVehicle(saved);
    if (formMode === 'create') {
      setStudioVehicle(saved);
      setStudioOpen(true);
      const next = new URLSearchParams(searchParams);
      next.set('studio', saved.id);
      setSearchParams(next, { replace: true });
    }
  };

  const handleToggleActive = async (vehicle: OwnerVehicle) => {
    setBusyVehicleId(vehicle.id);
    try {
      const response = await api.updateVehicle(vehicle.id, { isActive: !vehicle.isActive });
      upsertVehicle(response.vehicle);
      toast(
        response.vehicle.isActive
          ? 'QR resumed. Scanners can send alerts again.'
          : 'QR paused. Scanners now see a paused message.',
        'success',
      );
    } catch (err) {
      toast(errorMessage(err, 'Could not update this QR.'), 'error');
    } finally {
      setBusyVehicleId(null);
    }
  };

  const handleSaveParkingSpot = async (
    vehicle: OwnerVehicle,
    lat: number,
    lng: number,
    note: string | null,
  ): Promise<boolean> => {
    try {
      const response = await api.saveVehicleParkingSpot(vehicle.id, { lat, lng, note });
      upsertVehicle(response.vehicle);
      toast(
        'Parking spot saved. Scanners must now verify nearby or capture a live photo.',
        'success',
      );
      return true;
    } catch (err) {
      toast(errorMessage(err, 'Could not save the parking spot.'), 'error');
      return false;
    }
  };

  const handleClearParkingSpot = async (vehicle: OwnerVehicle): Promise<boolean> => {
    try {
      const response = await api.clearVehicleParkingSpot(vehicle.id);
      upsertVehicle(response.vehicle);
      toast('Parking spot cleared. Live camera proof is now required.', 'success');
      return true;
    } catch (err) {
      toast(errorMessage(err, 'Could not clear the parking spot.'), 'error');
      return false;
    }
  };

  const handleConfirm = async () => {
    if (!confirmAction) return;
    setConfirmLoading(true);
    try {
      if (confirmAction.kind === 'regenerate') {
        const response = await api.regenerateVehicleQr(confirmAction.vehicle.id);
        upsertVehicle(response.vehicle);
        toast('New QR generated. The old printed sticker no longer works.', 'success');
      } else {
        await api.deleteVehicle(confirmAction.vehicle.id);
        setVehicles((current) =>
          current.filter((vehicle) => vehicle.id !== confirmAction.vehicle.id),
        );
        if (studioVehicle?.id === confirmAction.vehicle.id) closeStudio();
        toast('Vehicle deleted. Its QR link is now invalid.', 'success');
      }
      setConfirmAction(null);
    } catch (err) {
      toast(errorMessage(err, 'Could not complete that action.'), 'error');
    } finally {
      setConfirmLoading(false);
    }
  };

  const activeCount = useMemo(
    () => vehicles.filter((vehicle) => vehicle.isActive).length,
    [vehicles],
  );
  const pausedCount = vehicles.length - activeCount;

  const stats = [
    {
      label: 'Vehicles',
      value: vehicles.length,
      icon: Car,
      tone: 'bg-mint-100 text-pine',
    },
    {
      label: 'Active QRs',
      value: activeCount,
      icon: QrCode,
      tone: 'bg-mint-100 text-pine',
    },
    {
      label: 'Paused',
      value: pausedCount,
      icon: Pause,
      tone: 'bg-amber-soft text-[#8A5B0A]',
    },
    {
      label: 'Needs reply',
      value: unreadCount,
      icon: Bell,
      tone: 'bg-coral-soft text-coral',
    },
  ];

  const tabCopy: Record<Tab, { eyebrow: string; title: string; description: string }> = {
    vehicles: {
      eyebrow: 'Owner dashboard',
      title: `Namaste, ${firstName(user?.name)}`,
      description: 'Your private parking control room. Print, pause and manage every QR.',
    },
    alerts: {
      eyebrow: 'Two-way alerts',
      title: 'Live alert inbox',
      description: 'Private pings from scanners, with one-tap replies that appear live on their phone.',
    },
    settings: {
      eyebrow: 'Account',
      title: 'Settings & notifications',
      description: 'Choose how ParkPing reaches you — and keep every contact detail private.',
    },
    report: {
      eyebrow: 'Support',
      title: 'Report a problem',
      description: 'Send a bug report with an optional screenshot straight to the ParkPing owner.',
    },
  };

  return (
    <div className="min-h-screen bg-cream lg:flex">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-[264px] shrink-0 flex-col border-r border-ink/10 bg-white/65 px-6 py-6 backdrop-blur lg:flex">
        <Logo />
        <Button leftIcon={Plus} fullWidth className="mt-6" onClick={openAdd}>
          Add vehicle
        </Button>

        <nav className="mt-6 space-y-1" aria-label="Dashboard">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const selected = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                aria-current={selected ? 'page' : undefined}
                className={cn(
                  'flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left text-sm font-semibold transition',
                  selected
                    ? 'bg-pine text-cream shadow-[0_10px_24px_-14px_rgba(14,90,67,0.85)]'
                    : 'text-ink-muted hover:bg-ink/[0.05] hover:text-ink',
                )}
              >
                <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                <span className="flex-1">{item.label}</span>
                {item.id === 'alerts' && unreadCount > 0 ? (
                  <span
                    className={cn(
                      'flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[10px] font-bold',
                      selected ? 'bg-lime text-ink' : 'bg-coral text-white',
                    )}
                  >
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="mt-auto space-y-3">
          <div className="rounded-2xl border border-pine/10 bg-mint-50 p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-pine">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Privacy shield on
            </p>
            <p className="mt-1.5 text-[11px] leading-5 text-ink-muted">
              Your phone, email and Telegram ID are never shown to scanners.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setTab('settings')}
            className="flex w-full items-center gap-3 rounded-2xl border border-ink/10 bg-white p-3 text-left transition hover:border-ink/20"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-pine text-xs font-bold text-cream">
              {initials(user?.name ?? 'ParkPing')}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-bold text-ink">
                {user?.name ?? 'Owner'}
              </span>
              <span className="block truncate font-mono text-[10px] text-ink-muted">
                {user?.phone
                  ? user.phone.startsWith('email:')
                    ? user.email ?? 'Email verified'
                    : user.phone
                  : 'Loading…'}
              </span>
            </span>
            <Settings className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          </button>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        {/* Mobile header */}
        <header className="sticky top-0 z-40 border-b border-ink/10 bg-cream/90 backdrop-blur-xl lg:hidden">
          <div className="flex h-12 items-center justify-between px-3.5">
            <Logo size="sm" />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={openAdd}
                className="flex h-10 w-10 items-center justify-center rounded-full bg-pine text-cream shadow-sm active:scale-95"
                aria-label="Add vehicle"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setTab('settings')}
                className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-[11px] font-bold text-pine ring-1 ring-ink/10 active:scale-95"
                aria-label="Open settings"
              >
                {initials(user?.name ?? 'P')}
              </button>
            </div>
          </div>
        </header>

        {/* Desktop top bar */}
        <div className="hidden items-center justify-between border-b border-ink/10 px-8 py-4 lg:flex">
          <p className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-pine" aria-hidden="true" />
            All systems private
          </p>
          <div className="flex items-center gap-3">
            <Badge tone="success" dot>
              Privacy shield on
            </Badge>
            <Button size="sm" leftIcon={Plus} onClick={openAdd}>
              Add vehicle
            </Button>
          </div>
        </div>

        <main className="px-3 pb-28 pt-3 sm:px-6 sm:pt-5 lg:px-8 lg:pb-8 lg:pt-8">
          <div className="mx-auto max-w-6xl">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
              <div>
                <p className="eyebrow hidden sm:block">{tabCopy[activeTab].eyebrow}</p>
                <h1 className="font-display text-xl font-extrabold tracking-tight text-ink sm:mt-1.5 sm:text-3xl">
                  {tabCopy[activeTab].title}
                </h1>
                <p className="mt-0.5 hidden max-w-2xl text-sm leading-6 text-ink-muted sm:mt-1.5 sm:block">
                  {tabCopy[activeTab].description}
                </p>
              </div>
              {activeTab === 'vehicles' ? (
                <Button leftIcon={Plus} onClick={openAdd} className="hidden sm:inline-flex">
                  Add vehicle
                </Button>
              ) : null}
            </div>

            {showInstallBanner ? (
              <div className="mt-2.5 flex items-center gap-2 rounded-2xl border border-pine/15 bg-mint-50 px-2.5 py-2 sm:mt-4 sm:gap-3 sm:px-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-pine shadow-sm">
                  <Download className="h-4 w-4" aria-hidden="true" />
                </span>
                <p className="min-w-0 flex-1 text-[11px] font-semibold leading-4 text-ink sm:text-xs">
                  Install ParkPing for lock-screen alerts
                </p>
                <Button
                  size="sm"
                  leftIcon={Download}
                  loading={install.prompting}
                  className="h-10 shrink-0 px-3 sm:h-9"
                  onClick={() => void handleInstallApp()}
                >
                  Install
                </Button>
                <button
                  type="button"
                  onClick={install.dismissBanner}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ink-muted transition hover:bg-ink/5 hover:text-ink"
                  aria-label="Dismiss install banner"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ) : null}

            {showWelcome ? (
              <div className="mt-2.5 flex items-start gap-2.5 rounded-2xl border border-lime-dark/30 bg-lime/30 p-3 sm:mt-5 sm:gap-3 sm:rounded-3xl sm:p-5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-lime text-ink sm:h-10 sm:w-10 sm:rounded-2xl">
                  <Sparkles className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-ink sm:text-sm">
                    Your private parking QR is live!
                  </p>
                  <p className="mt-0.5 text-[11px] leading-4 text-ink-soft sm:mt-1 sm:text-xs sm:leading-5">
                    Download the high-res lamination card, print it at 3.75 × 5 in, and stick it
                    inside your windshield. No phone number is printed anywhere.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={dismissWelcome}
                  className="-mr-1 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ink-muted transition hover:bg-ink/5 hover:text-ink"
                  aria-label="Dismiss welcome message"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ) : null}

            {error ? (
              <div className="mt-2.5 flex flex-col gap-2.5 rounded-2xl border border-coral/20 bg-coral-soft p-3 sm:mt-5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
                <p className="flex items-start gap-2 text-xs font-medium text-[#A83A24] sm:text-sm">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {error}
                </p>
                <Button variant="secondary" size="sm" onClick={() => void loadVehicles()}>
                  Try again
                </Button>
              </div>
            ) : null}

            {activeTab === 'vehicles' ? (
              <div className="mt-3 sm:mt-6">
                <div className="grid grid-cols-4 gap-1.5 sm:gap-2.5">
                  {stats.map((stat) => {
                    const Icon = stat.icon;
                    return (
                      <div
                        key={stat.label}
                        className="min-w-0 rounded-xl border border-ink/10 bg-white px-2 py-1.5 shadow-sm sm:rounded-2xl sm:p-4"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-[8px] font-bold uppercase tracking-[0.08em] text-ink-muted sm:text-[10px] sm:tracking-[0.14em]">
                            {stat.label}
                          </span>
                          <span
                            className={cn(
                              'hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg sm:flex',
                              stat.tone,
                            )}
                          >
                            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                          </span>
                        </div>
                        <p className="mt-0.5 font-display text-lg font-extrabold leading-tight text-ink sm:mt-2 sm:text-2xl">
                          {loading ? '—' : stat.value}
                        </p>
                      </div>
                    );
                  })}
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 sm:mt-7 sm:gap-3">
                  <div>
                    <h2 className="font-display text-base font-bold text-ink sm:text-lg">
                      Your vehicles
                    </h2>
                    <p className="mt-0.5 hidden text-xs text-ink-muted sm:block">
                      Each vehicle has its own QR, privacy settings and alert history.
                    </p>
                  </div>
                  {vehicles.length > 0 ? (
                    <span className="hidden rounded-full border border-ink/10 bg-white px-2.5 py-1 text-[11px] font-bold text-ink-muted sm:inline">
                      {vehicles.length} total
                    </span>
                  ) : null}
                </div>

                {loading ? (
                  <div className="mt-3 grid gap-3 sm:mt-4 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3">
                    {[0, 1, 2].map((index) => (
                      <div
                        key={index}
                        className="overflow-hidden rounded-2xl border border-ink/10 bg-white sm:rounded-3xl"
                      >
                        <div className="skeleton hidden aspect-[16/10] rounded-none sm:block" />
                        <div className="space-y-2.5 p-3.5 sm:space-y-3 sm:p-5">
                          <div className="skeleton h-4 w-1/2" />
                          <div className="skeleton h-6 w-2/3" />
                          <div className="skeleton h-10 w-full rounded-full" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : vehicles.length === 0 ? (
                  <div className="mt-3 sm:mt-4">
                    <EmptyState
                      icon={Car}
                      title="No vehicles yet"
                      description="Add your car, bike or scooter to generate a private parking QR and a lamination-ready windshield card."
                      action={
                        <Button leftIcon={Plus} onClick={openAdd}>
                          Add your first vehicle
                        </Button>
                      }
                    />
                  </div>
                ) : (
                  <div className="mt-3 grid gap-3 sm:mt-4 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3">
                    {vehicles.map((vehicle) => (
                      <VehicleCard
                        key={vehicle.id}
                        vehicle={vehicle}
                        busy={busyVehicleId === vehicle.id}
                        onStudio={() => {
                          setStudioVehicle(vehicle);
                          setStudioOpen(true);
                        }}
                        onEdit={() => openEdit(vehicle)}
                        onToggleActive={() => void handleToggleActive(vehicle)}
                        onRegenerate={() =>
                          setConfirmAction({ kind: 'regenerate', vehicle })
                        }
                        onDelete={() => setConfirmAction({ kind: 'delete', vehicle })}
                        onSaveSpot={(lat, lng, note) =>
                          handleSaveParkingSpot(vehicle, lat, lng, note)
                        }
                        onClearSpot={() => handleClearParkingSpot(vehicle)}
                      />
                    ))}
                  </div>
                )}

                <div className="mt-5 flex flex-col items-start gap-2.5 rounded-2xl border border-pine/10 bg-mint-50 p-3 sm:mt-8 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:rounded-3xl sm:p-5">
                  <div className="flex items-start gap-2.5 sm:gap-3">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-pine sm:h-5 sm:w-5"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-xs font-bold text-ink sm:text-sm">
                        Every QR is private by default
                      </p>
                      <p className="mt-0.5 text-[11px] leading-4 text-ink-muted sm:text-xs sm:leading-5">
                        Phone, email, Telegram ID and your full name are never returned to
                        scanners. You control the first name and plate masking per vehicle.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {activeTab === 'alerts' ? (
              <div className="mt-3 sm:mt-6">
                <AlertsPanel vehicles={vehicles} onUnreadCountChange={setUnreadCount} />
              </div>
            ) : null}

            {activeTab === 'settings' ? (
              <div className="mt-3 sm:mt-6">
                <SettingsPanel />
              </div>
            ) : null}

            {activeTab === 'report' ? (
              <div className="mt-3 sm:mt-6">
                <SupportReportCard />
              </div>
            ) : null}
          </div>
        </main>
      </div>

      {/* Mobile bottom tab bar */}
      <nav
        className="fixed inset-x-0 bottom-0 z-50 border-t border-ink/10 bg-white/95 px-2 pt-1 shadow-[0_-8px_30px_-18px_rgba(11,31,24,0.35)] backdrop-blur-xl lg:hidden"
        style={{ paddingBottom: 'max(0.35rem, env(safe-area-inset-bottom))' }}
        aria-label="Dashboard tabs"
      >
        <div className="mx-auto grid max-w-md grid-cols-4 gap-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const selected = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                aria-current={selected ? 'page' : undefined}
                className={cn(
                  'flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-2xl px-1.5 py-1.5 text-[10px] font-bold transition active:scale-[0.98]',
                  selected
                    ? 'bg-pine text-cream shadow-sm'
                    : 'text-ink-muted hover:bg-ink/[0.04] hover:text-ink',
                )}
              >
                <span className="relative">
                  <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                  {item.id === 'alerts' && unreadCount > 0 ? (
                    <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-coral px-1 text-[9px] font-bold text-white ring-2 ring-white">
                      {unreadCount > 9 ? '9+' : unreadCount}
                    </span>
                  ) : null}
                </span>
                <span className="truncate">{item.mobileLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <CardStudio open={studioOpen} onClose={closeStudio} vehicle={studioVehicle} />

      <VehicleFormModal
        open={formOpen}
        mode={formMode}
        vehicle={editingVehicle}
        onClose={() => setFormOpen(false)}
        onSaved={handleVehicleSaved}
      />

      <ConfirmDialog
        open={Boolean(confirmAction)}
        onClose={() => {
          if (!confirmLoading) setConfirmAction(null);
        }}
        onConfirm={() => void handleConfirm()}
        title={
          confirmAction?.kind === 'regenerate'
            ? 'Generate a brand-new QR?'
            : 'Delete this vehicle?'
        }
        description={
          confirmAction?.kind === 'regenerate'
            ? `The existing sticker for “${confirmAction.vehicle.vehicleLabel}” will stop working immediately. You will need to print the new card.`
            : `“${confirmAction?.vehicle.vehicleLabel ?? 'This vehicle'}” and its QR link will be permanently removed. This cannot be undone.`
        }
        confirmLabel={confirmAction?.kind === 'regenerate' ? 'Generate new QR' : 'Delete vehicle'}
        loading={confirmLoading}
        tone="danger"
      />

      <CallModal
        open={Boolean(incomingCall)}
        role="owner"
        roomId={incomingCall?.roomId ?? ''}
        token={incomingCall?.token ?? ''}
        alertId={incomingCall?.alertId ?? ''}
        vehicleLabel={incomingCall?.vehicleLabel ?? ''}
        iceServers={incomingCall?.iceServers}
        onClose={closeIncomingCall}
      />
    </div>
  );
}
