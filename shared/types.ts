// LOCKED SHARED CONTRACT — Owned by Backend (Antigravity).
// Frontend (OpenCode AI) should read/import from this file WITHOUT editing it.

export type VehicleType = 'car' | 'suv' | 'bike' | 'scooter' | 'other';

export type AlertReasonCode =
  | 'blocking_exit'
  | 'lights_on'
  | 'window_open'
  | 'tow_warning'
  | 'emergency'
  | 'other'
  | 'voice_call';

export type AlertStatus = 'sent' | 'acknowledged' | 'replied';

export type CallStatus = 'ringing' | 'connected' | 'missed' | 'declined' | 'ended';

export interface CallIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type QuickReplyCode =
  | 'coming_2_min'
  | 'coming_5_min'
  | 'coming_10_min'
  | 'moved_already'
  | 'custom';

export type NotificationChannel = 'in_app' | 'telegram' | 'email' | 'push' | 'sms_stub';

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface OwnerProfile {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  telegramLinked: boolean;
  notifyTelegram: boolean;
  notifyEmail: boolean;
  notifyPush: boolean;
  notifyInApp: boolean;
  allowVoiceCalls: boolean;
  autoRecordCalls: boolean;
  createdAt: string;
}

export interface AuthSuccessResponse {
  token: string;
  user: OwnerProfile;
}

export interface ParkingSpot {
  lat: number;
  lng: number;
  note: string | null;
  savedAt: string;
}

export interface OwnerVehicle {
  id: string;
  publicTag: string;
  qrToken: string;
  scanPath: string; // e.g. "/v/<qrToken>"
  plateNumber: string;
  maskedPlate: string;
  vehicleType: VehicleType;
  vehicleLabel: string;
  photoUrl: string | null;
  showOwnerFirstName: boolean;
  showFullPlate: boolean;
  isActive: boolean;
  pausedMessage: string | null;
  parkingSpot: ParkingSpot | null;
  createdAt: string;
  updatedAt: string;
}

export interface OnboardingResponse {
  token: string;
  user: OwnerProfile;
  vehicle: OwnerVehicle;
}

export interface PresetReasonOption {
  code: AlertReasonCode;
  label: string;
  urgent: boolean;
}

/**
 * STRICT PRIVACY BOUNDARY:
 * Never contains phone, email, telegramChatId, ownerId, or full name.
 */
export interface PublicScanVehicle {
  publicTag: string;
  vehicleLabel: string;
  vehicleType: VehicleType;
  displayPlate: string;
  ownerDisplayName: string | null;
  photoUrl: string | null;
  isActive: boolean;
  pausedMessage: string | null;
  /** True when the owner saved a parking spot; coordinates are never exposed publicly. */
  requiresLocationMatch: boolean;
  /** True when the owner allows free private in-app voice calls. */
  allowVoiceCalls: boolean;
  presetReasons: PresetReasonOption[];
}

export interface CreateScanAlertRequest {
  reasonCode: AlertReasonCode;
  message?: string;
  scannerHint?: string;
  scannerLat?: number;
  scannerLng?: number;
}

export interface CreateScanAlertResponse {
  alertId: string;
  scannerViewToken: string;
  status: AlertStatus;
  deliveryChannels: NotificationChannel[];
  createdAt: string;
}

export interface PublicAlertStatus {
  alertId: string;
  status: AlertStatus;
  reasonCode: AlertReasonCode;
  quickReplyCode: QuickReplyCode | null;
  ownerReplyText: string | null;
  createdAt: string;
  repliedAt: string | null;
}

export type AlertVerificationType = 'gps_verified' | 'live_camera';

export interface OwnerAlertItem {
  id: string;
  vehicleId: string;
  vehicleLabel: string;
  maskedPlate: string;
  publicTag: string;
  reasonCode: AlertReasonCode;
  message: string | null;
  scannerHint: string | null;
  status: AlertStatus;
  quickReplyCode: QuickReplyCode | null;
  ownerReplyText: string | null;
  deliveryChannels: NotificationChannel[];
  verificationType: AlertVerificationType | null;
  distanceMeters: number | null;
  hasProof: boolean;
  proofExpiresAt: string | null;
  callStatus: CallStatus | null;
  callDurationSec: number | null;
  /** True when an unexpired recording exists; raw audio is never inlined in list responses. */
  hasRecording: boolean;
  recordingExpiresAt: string | null;
  isScannerMuted: boolean;
  createdAt: string;
  repliedAt: string | null;
}

export interface CreateCallResponse {
  roomId: string;
  scannerToken: string;
  alertId: string;
  iceServers: CallIceServer[];
}

export interface IncomingCallInfo {
  roomId: string;
  ownerToken: string;
  alertId: string;
  vehicleLabel: string;
  createdAt: string;
  iceServers: CallIceServer[];
}

export interface IncomingCallResponse {
  call: IncomingCallInfo | null;
}

export interface CallRecordingUploadResponse {
  ok: true;
  hasRecording: boolean;
  recordingExpiresAt: string;
  callDurationSec: number | null;
}

export interface MuteScannerResponse {
  ok: true;
  mutedUntil: string;
}

export interface OwnerAlertReplyPreview {
  id: string;
  vehicleLabel: string;
  maskedPlate: string;
  reasonCode: AlertReasonCode;
  message: string | null;
  scannerHint: string | null;
  status: AlertStatus;
  quickReplyCode: QuickReplyCode | null;
  ownerReplyText: string | null;
  createdAt: string;
  repliedAt: string | null;
}

export interface ReplyToAlertRequest {
  quickReplyCode: QuickReplyCode;
  customReply?: string;
  ownerReplyToken?: string;
}

export interface VehicleQrPayload {
  scanUrl: string;
  scanPath: string;
  qrSvg: string;
  qrDataUrl: string;
}

export interface TelegramLinkCodeResponse {
  linkCode: string;
  expiresAt: string;
  botUsername: string | null;
  deepLinkUrl: string | null;
}

/** Response for GET /api/auth/push/public-key. */
export interface PushPublicKeyResponse {
  configured: boolean;
  publicKey: string | null;
}

/** Browser PushSubscription.toJSON() shape sent to POST /api/auth/push/subscribe. */
export interface PushSubscriptionPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}
