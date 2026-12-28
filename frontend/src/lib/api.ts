import type {
  ApiErrorResponse,
  AuthSuccessResponse,
  CallRecordingUploadResponse,
  CreateCallResponse,
  CreateScanAlertRequest,
  CreateScanAlertResponse,
  IncomingCallResponse,
  OnboardingResponse,
  MuteScannerResponse,
  OwnerAlertItem,
  OwnerAlertReplyPreview,
  OwnerProfile,
  OwnerVehicle,
  PublicAlertStatus,
  PublicScanVehicle,
  PushPublicKeyResponse,
  PushSubscriptionPayload,
  ReplyToAlertRequest,
  TelegramLinkCodeResponse,
  VehicleQrPayload,
  VehicleType,
} from './types';

export const TOKEN_KEY = 'parkping_token';
const USER_KEY = 'parkping_user';
const API_BASE = (import.meta.env.VITE_API_URL?.trim() || '').replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (!API_BASE || /^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

export const WAKE_UP_MESSAGE = 'Waking up server, retrying...';
const WAKE_UP_RETRY_DELAY_MS = 1500;
const WAKE_UP_HTTP_STATUSES = new Set([502, 503, 504]);

type ServerWakeUpListener = (waking: boolean, message: string) => void;

const wakeUpListeners = new Set<ServerWakeUpListener>();
let activeWakeUps = 0;

function emitWakeUpState(): void {
  const waking = activeWakeUps > 0;
  for (const listener of wakeUpListeners) {
    try {
      listener(waking, WAKE_UP_MESSAGE);
    } catch {
      /* listener errors must never break API requests */
    }
  }
}

function beginWakeUp(): void {
  activeWakeUps += 1;
  emitWakeUpState();
}

function endWakeUp(): void {
  activeWakeUps = Math.max(0, activeWakeUps - 1);
  emitWakeUpState();
}

/** Subscribe to cold-start retry state so UIs can show the wake-up message. */
export function subscribeToServerWakeUp(listener: ServerWakeUpListener): () => void {
  wakeUpListeners.add(listener);
  listener(activeWakeUps > 0, WAKE_UP_MESSAGE);
  return () => {
    wakeUpListeners.delete(listener);
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

function isWakeUpStatus(status: number): boolean {
  return WAKE_UP_HTTP_STATUSES.has(status);
}

/** Resolves a backend-served asset path (e.g. /uploads/vehicles/x.webp) against VITE_API_URL. */
export function assetUrl(path: string | null | undefined): string {
  if (!path) return '';
  if (/^(?:https?:|data:|blob:)/i.test(path)) return path;
  return apiUrl(path);
}

/* ------------------------------------------------------------------ */
/* Token + cached profile                                              */
/* ------------------------------------------------------------------ */

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* Storage can be unavailable in private modes — the cookie session still works. */
  }
}

export function getStoredUser(): OwnerProfile | null {
  try {
    const raw = window.localStorage.getItem(USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OwnerProfile;
    return parsed && typeof parsed.id === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function setStoredUser(user: OwnerProfile | null): void {
  try {
    if (user) window.localStorage.setItem(USER_KEY, JSON.stringify(user));
    else window.localStorage.removeItem(USER_KEY);
  } catch {
    /* noop */
  }
}

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

function extractRetryAfter(details: unknown): number | undefined {
  if (!details || typeof details !== 'object') return undefined;
  const record = details as Record<string, unknown>;
  const raw =
    record.retryAfterSeconds ?? record.retryAfter ?? record.retry_after_seconds ?? record.retry_after;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.ceil(raw));
  if (typeof raw === 'string') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return Math.max(0, Math.ceil(parsed));
  }
  return undefined;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly retryAfterSeconds?: number;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = extractRetryAfter(details);
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isServerWakeUpError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.code === 'NETWORK_ERROR' || error.code === 'SERVICE_UNAVAILABLE') return true;
  return (
    (error.status === 502 || error.status === 503 || error.status === 504) &&
    error.code.startsWith('HTTP_')
  );
}

export function errorMessage(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (error instanceof ApiError) {
    if (error.code === 'NETWORK_ERROR') {
      return 'Could not reach the ParkPing server. Check your connection and try again.';
    }
    if (isServerWakeUpError(error)) {
      return 'The ParkPing server is waking up. Please try again in a moment.';
    }
    return error.message || fallback;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/* ------------------------------------------------------------------ */
/* Core fetch                                                          */
/* ------------------------------------------------------------------ */

type RequestOptions = Omit<RequestInit, 'headers'> & {
  headers?: HeadersInit;
  /** Attach the Bearer token when one is stored. Defaults to true. */
  auth?: boolean;
};

async function fetchWithWakeRetry(
  url: string,
  init: RequestInit,
  canRetry: boolean,
): Promise<Response> {
  let firstResponse: Response;
  try {
    firstResponse = await fetch(url, init);
  } catch (firstError) {
    if (!canRetry) throw firstError;
    // Render Free sleeps after idle; the first request can fail before the
    // instance wakes. Retry once after showing a friendly wake-up message.
    beginWakeUp();
    try {
      await delay(WAKE_UP_RETRY_DELAY_MS);
      return await fetch(url, init);
    } finally {
      endWakeUp();
    }
  }

  if (!canRetry || !isWakeUpStatus(firstResponse.status)) return firstResponse;

  // Drain the proxy/cold-start error body before retrying the request.
  try {
    await firstResponse.text();
  } catch {
    /* ignore body read failures */
  }

  beginWakeUp();
  try {
    await delay(WAKE_UP_RETRY_DELAY_MS);
    return await fetch(url, init);
  } finally {
    endWakeUp();
  }
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { auth = true, headers: providedHeaders, ...init } = options;
  const headers = new Headers(providedHeaders);

  if (!headers.has('Accept')) headers.set('Accept', 'application/json');

  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (auth) {
    const token = getStoredToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }

  const method = (init.method ?? 'GET').toUpperCase();
  const canRetry = method === 'GET' || method === 'POST';

  let response: Response;
  try {
    response = await fetchWithWakeRetry(
      apiUrl(path),
      {
        ...init,
        headers,
        credentials: 'include',
      },
      canRetry,
    );
  } catch {
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      'Could not reach the ParkPing server. Check your connection and try again.',
    );
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = text;
    }
  }

  if (!response.ok) {
    const errorBody =
      payload && typeof payload === 'object'
        ? (payload as ApiErrorResponse).error
        : undefined;
    const fallbackMessage = isWakeUpStatus(response.status)
      ? 'The ParkPing server is waking up. Please try again in a moment.'
      : `Request failed with status ${response.status}.`;
    throw new ApiError(
      response.status,
      errorBody?.code ?? `HTTP_${response.status}`,
      errorBody?.message ?? fallbackMessage,
      errorBody?.details,
    );
  }

  return payload as T;
}

/* ------------------------------------------------------------------ */
/* Request/response helpers (field names mirror the locked contract)   */
/* ------------------------------------------------------------------ */

export interface LoginInput {
  phone: string;
  password: string;
}

export interface RegisterInput {
  name: string;
  phone: string;
  password: string;
  email?: string;
  telegramChatId?: string;
}

export interface UpdatePreferencesInput {
  name?: string;
  email?: string | null;
  telegramChatId?: string | null;
  notifyTelegram?: boolean;
  notifyEmail?: boolean;
  notifyPush?: boolean;
  notifyInApp?: boolean;
  allowVoiceCalls?: boolean;
  autoRecordCalls?: boolean;
}

export interface CreateVehicleInput {
  plateNumber: string;
  vehicleType: VehicleType;
  vehicleLabel: string;
  showOwnerFirstName?: boolean;
  showFullPlate?: boolean;
}

export type SupportCategory = 'bug' | 'qr_issue' | 'notifications' | 'account' | 'other';

export interface SubmitSupportReportInput {
  category: SupportCategory;
  subject: string;
  message: string;
  pageUrl?: string;
  screenshot?: File | null;
}

export interface SubmitSupportReportResponse {
  reportId: string;
  status: 'received';
  createdAt: string;
  hasScreenshot?: boolean;
}

export interface UpdateVehicleInput {
  plateNumber?: string;
  vehicleType?: VehicleType;
  vehicleLabel?: string;
  showOwnerFirstName?: boolean;
  showFullPlate?: boolean;
  isActive?: boolean;
  pausedMessage?: string | null;
}

function appendBoolean(form: FormData, key: string, value: boolean | undefined): void {
  if (typeof value === 'boolean') form.append(key, value ? 'true' : 'false');
}

/* ------------------------------------------------------------------ */
/* API surface                                                         */
/* ------------------------------------------------------------------ */

export const api = {
  /* Health */
  health: () =>
    request<{ ok: boolean; service: string; timestamp: string }>('/api/health', { auth: false }),

  /* Onboarding + auth */
  onboarding: (form: FormData) =>
    request<OnboardingResponse>('/api/onboarding', {
      method: 'POST',
      body: form,
      auth: false,
    }),

  register: (input: RegisterInput) =>
    request<AuthSuccessResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
      auth: false,
    }),

  login: (input: LoginInput) =>
    request<AuthSuccessResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
      auth: false,
    }),

  firebaseLogin: (idToken: string, handoffCode?: string | null) =>
    request<AuthSuccessResponse>('/api/auth/firebase-login', {
      method: 'POST',
      body: JSON.stringify({
        idToken,
        ...(handoffCode ? { handoffCode } : {}),
      }),
      auth: false,
    }),

  startHandoff: (email: string) =>
    request<{ handoffCode: string; expiresAt: string }>('/api/auth/handoff/start', {
      method: 'POST',
      body: JSON.stringify({ email }),
      auth: false,
    }),

  checkHandoffStatus: (code: string) =>
    request<
      | { status: 'pending' | 'expired' }
      | { status: 'verified'; token: string; user: OwnerProfile }
    >(`/api/auth/handoff/status?code=${encodeURIComponent(code)}`, { auth: false }),

  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),

  me: () => request<{ user: OwnerProfile }>('/api/auth/me'),

  updatePreferences: (input: UpdatePreferencesInput) =>
    request<{ user: OwnerProfile }>('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  telegramLinkCode: () =>
    request<TelegramLinkCodeResponse>('/api/auth/telegram/link-code', { method: 'POST' }),

  /* Web Push (100% free forever phone alerts) */
  getPushPublicKey: () =>
    request<PushPublicKeyResponse>('/api/auth/push/public-key', { auth: false }),

  subscribePush: (subscription: PushSubscriptionPayload) =>
    request<{ ok: true; subscription: { id: string; createdAt: string } }>(
      '/api/auth/push/subscribe',
      {
        method: 'POST',
        body: JSON.stringify(subscription),
      },
    ),

  unsubscribePush: (endpoint?: string) =>
    request<{ ok: true; removed: number }>('/api/auth/push/subscribe', {
      method: 'DELETE',
      ...(endpoint ? { body: JSON.stringify({ endpoint }) } : {}),
    }),

  testPush: () =>
    request<{ ok: boolean; sent: number; failed: number; removed: number }>(
      '/api/auth/push/test',
      { method: 'POST' },
    ),

  /* Vehicles */
  getVehicles: () => request<{ vehicles: OwnerVehicle[] }>('/api/vehicles'),

  getVehicle: (id: string) =>
    request<{ vehicle: OwnerVehicle }>(`/api/vehicles/${encodeURIComponent(id)}`),

  createVehicle: (input: CreateVehicleInput, photo?: File | null) => {
    const form = new FormData();
    form.append('plateNumber', input.plateNumber);
    form.append('vehicleType', input.vehicleType);
    form.append('vehicleLabel', input.vehicleLabel);
    appendBoolean(form, 'showOwnerFirstName', input.showOwnerFirstName);
    appendBoolean(form, 'showFullPlate', input.showFullPlate);
    if (photo) form.append('photo', photo);
    return request<{ vehicle: OwnerVehicle }>('/api/vehicles', { method: 'POST', body: form });
  },

  updateVehicle: (id: string, input: UpdateVehicleInput) =>
    request<{ vehicle: OwnerVehicle }>(`/api/vehicles/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  saveVehicleParkingSpot: (id: string, input: { lat: number; lng: number; note?: string | null }) =>
    request<{ vehicle: OwnerVehicle }>(
      `/api/vehicles/${encodeURIComponent(id)}/parking-spot`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    ),

  clearVehicleParkingSpot: (id: string) =>
    request<{ vehicle: OwnerVehicle }>(
      `/api/vehicles/${encodeURIComponent(id)}/parking-spot`,
      { method: 'DELETE' },
    ),

  uploadVehiclePhoto: (id: string, photo: File) => {
    const form = new FormData();
    form.append('photo', photo);
    return request<{ vehicle: OwnerVehicle }>(
      `/api/vehicles/${encodeURIComponent(id)}/photo`,
      { method: 'POST', body: form },
    );
  },

  deleteVehiclePhoto: (id: string) =>
    request<{ vehicle: OwnerVehicle }>(
      `/api/vehicles/${encodeURIComponent(id)}/photo`,
      { method: 'DELETE' },
    ),

  regenerateVehicleQr: (id: string) =>
    request<{ vehicle: OwnerVehicle }>(
      `/api/vehicles/${encodeURIComponent(id)}/regenerate-qr`,
      { method: 'POST' },
    ),

  deleteVehicle: (id: string) =>
    request<{ ok: true }>(`/api/vehicles/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getVehicleQr: (id: string, origin: string) => {
    const query = new URLSearchParams({ origin, format: 'json' });
    return request<VehicleQrPayload>(
      `/api/vehicles/${encodeURIComponent(id)}/qr?${query.toString()}`,
    );
  },

  /* Public scan flow — deliberately sent without the owner Bearer token. */
  getScanVehicle: (token: string) =>
    request<PublicScanVehicle>(`/api/scan/${encodeURIComponent(token)}`, { auth: false }),

  createScanAlert: (
    token: string,
    input: CreateScanAlertRequest,
    proof?: Blob | null,
  ) => {
    if (proof) {
      const form = new FormData();
      form.append('reasonCode', input.reasonCode);
      if (input.message) form.append('message', input.message);
      if (input.scannerHint) form.append('scannerHint', input.scannerHint);
      if (typeof input.scannerLat === 'number' && Number.isFinite(input.scannerLat)) {
        form.append('scannerLat', String(input.scannerLat));
      }
      if (typeof input.scannerLng === 'number' && Number.isFinite(input.scannerLng)) {
        form.append('scannerLng', String(input.scannerLng));
      }
      form.append('proof', proof, 'live-proof.jpg');
      return request<CreateScanAlertResponse>(
        `/api/scan/${encodeURIComponent(token)}/alert`,
        {
          method: 'POST',
          body: form,
          auth: false,
        },
      );
    }
    return request<CreateScanAlertResponse>(
      `/api/scan/${encodeURIComponent(token)}/alert`,
      {
        method: 'POST',
        body: JSON.stringify(input),
        auth: false,
      },
    );
  },

  getScanAlertStatus: (token: string, alertId: string, viewToken: string) => {
    const query = new URLSearchParams({ viewToken });
    return request<PublicAlertStatus>(
      `/api/scan/${encodeURIComponent(token)}/alerts/${encodeURIComponent(alertId)}?${query.toString()}`,
      { auth: false },
    );
  },

  /** Starts a free private call room for this scanned QR (no login needed). */
  startScanCall: (token: string) =>
    request<CreateCallResponse>(`/api/scan/${encodeURIComponent(token)}/call`, {
      method: 'POST',
      auth: false,
    }),

  /* Owner alerts + two-way replies */
  getIncomingCall: () =>
    request<IncomingCallResponse>('/api/alerts/incoming-call'),
  getAlerts: (params: { vehicleId?: string; unreadOnly?: boolean } = {}) => {
    const query = new URLSearchParams();
    if (params.vehicleId) query.set('vehicleId', params.vehicleId);
    if (params.unreadOnly) query.set('unreadOnly', 'true');
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ alerts: OwnerAlertItem[] }>(`/api/alerts${suffix}`);
  },

  getAlertProof: async (alertId: string): Promise<Blob> => {
    const headers = new Headers({ Accept: 'image/webp,image/*' });
    const token = getStoredToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    let response: Response;
    try {
      response = await fetch(apiUrl(`/api/alerts/${encodeURIComponent(alertId)}/proof`), {
        headers,
        credentials: 'include',
      });
    } catch {
      throw new ApiError(
        0,
        'NETWORK_ERROR',
        'Could not reach the ParkPing server. Check your connection and try again.',
      );
    }
    if (!response.ok) {
      let errorBody: ApiErrorResponse['error'] | undefined;
      try {
        const text = await response.text();
        if (text) {
          const parsed = JSON.parse(text) as ApiErrorResponse;
          errorBody = parsed.error;
        }
      } catch {
        /* ignore malformed error body */
      }
      throw new ApiError(
        response.status,
        errorBody?.code ?? `HTTP_${response.status}`,
        errorBody?.message ??
          (response.status === 404
            ? 'Proof photo is no longer available.'
            : 'Could not load proof photo.'),
      );
    }
    return response.blob();
  },

  muteAlertScanner: (alertId: string) =>
    request<MuteScannerResponse>(
      `/api/alerts/${encodeURIComponent(alertId)}/mute-scanner`,
      { method: 'POST' },
    ),

  uploadCallRecording: (alertId: string, recording: Blob, durationSec?: number | null) => {
    const form = new FormData();
    const rawType = recording.type || 'audio/webm';
    const extension = rawType.includes('mp4')
      ? 'm4a'
      : rawType.includes('ogg')
        ? 'ogg'
        : rawType.includes('mpeg')
          ? 'mp3'
          : 'webm';
    form.append('recording', recording, `call-recording.${extension}`);
    if (typeof durationSec === 'number' && Number.isFinite(durationSec)) {
      form.append('durationSec', String(Math.max(0, Math.min(180, Math.round(durationSec)))));
    }
    return request<CallRecordingUploadResponse>(
      `/api/alerts/${encodeURIComponent(alertId)}/call-recording`,
      { method: 'POST', body: form },
    );
  },

  getCallRecording: async (alertId: string): Promise<Blob> => {
    const headers = new Headers({ Accept: 'audio/*' });
    const token = getStoredToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    let response: Response;
    try {
      response = await fetch(apiUrl(`/api/alerts/${encodeURIComponent(alertId)}/call-recording`), {
        headers,
        credentials: 'include',
      });
    } catch {
      throw new ApiError(
        0,
        'NETWORK_ERROR',
        'Could not reach the ParkPing server. Check your connection and try again.',
      );
    }
    if (!response.ok) {
      let errorBody: ApiErrorResponse['error'] | undefined;
      try {
        const text = await response.text();
        if (text) {
          const parsed = JSON.parse(text) as ApiErrorResponse;
          errorBody = parsed.error;
        }
      } catch {
        /* ignore malformed error body */
      }
      throw new ApiError(
        response.status,
        errorBody?.code ?? `HTTP_${response.status}`,
        errorBody?.message ??
          (response.status === 404
            ? 'Call recording is no longer available.'
            : 'Could not load call recording.'),
      );
    }
    return response.blob();
  },

  deleteCallRecording: (alertId: string) =>
    request<{ ok: true; hasRecording: boolean; recordingExpiresAt: null }>(
      `/api/alerts/${encodeURIComponent(alertId)}/call-recording`,
      { method: 'DELETE' },
    ),

  getReplyPreview: (replyToken: string) => {
    const query = new URLSearchParams({ replyToken });
    return request<{ alert: OwnerAlertReplyPreview }>(
      `/api/alerts/reply-preview?${query.toString()}`,
      { auth: false },
    );
  },

  replyToAlert: (alertId: string, input: ReplyToAlertRequest, useAuth = true) =>
    request<{ alert: OwnerAlertItem }>(
      `/api/alerts/${encodeURIComponent(alertId)}/reply`,
      {
        method: 'POST',
        body: JSON.stringify(input),
        auth: useAuth,
      },
    ),

  /* Support / feedback (logged-in owners only, optional screenshot attachment) */
  submitSupportReport: (input: SubmitSupportReportInput) => {
    if (input.screenshot) {
      const form = new FormData();
      form.append('category', input.category);
      form.append('subject', input.subject);
      form.append('message', input.message);
      if (input.pageUrl) form.append('pageUrl', input.pageUrl);
      form.append('screenshot', input.screenshot);
      return request<SubmitSupportReportResponse>('/api/support', {
        method: 'POST',
        body: form,
      });
    }
    return request<SubmitSupportReportResponse>('/api/support', {
      method: 'POST',
      body: JSON.stringify({
        category: input.category,
        subject: input.subject,
        message: input.message,
        ...(input.pageUrl ? { pageUrl: input.pageUrl } : {}),
      }),
    });
  },
};
