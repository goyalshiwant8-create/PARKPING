import type {
  AlertReasonCode,
  NotificationChannel,
  PresetReasonOption,
  QuickReplyCode,
  VehicleType,
} from './types';

export interface ReasonMeta {
  label: string;
  description: string;
  urgent: boolean;
}

export const REASON_ORDER: AlertReasonCode[] = [
  'blocking_exit',
  'emergency',
  'tow_warning',
  'lights_on',
  'window_open',
  'other',
];

export const REASON_META: Record<AlertReasonCode, ReasonMeta> = {
  blocking_exit: {
    label: 'Blocking my exit',
    description: 'Your car is in the way',
    urgent: true,
  },
  emergency: {
    label: 'Emergency',
    description: 'Urgent medical or safety issue',
    urgent: true,
  },
  tow_warning: {
    label: 'Tow warning',
    description: 'A tow truck is nearby',
    urgent: true,
  },
  lights_on: {
    label: 'Lights are on',
    description: 'Headlights or indicators left on',
    urgent: false,
  },
  window_open: {
    label: 'Window open',
    description: 'A window looks open',
    urgent: false,
  },
  other: {
    label: 'Something else',
    description: 'Send a short note instead',
    urgent: false,
  },
  voice_call: {
    label: 'Free private call',
    description: 'Anonymous in-app voice call request',
    urgent: true,
  },
};

export const FALLBACK_PRESET_REASONS: PresetReasonOption[] = REASON_ORDER.map((code) => ({
  code,
  label: REASON_META[code].label,
  urgent: REASON_META[code].urgent,
}));

export function getPresetReasons(reasons: PresetReasonOption[] | undefined): PresetReasonOption[] {
  if (!reasons || reasons.length === 0) return FALLBACK_PRESET_REASONS;
  const known = new Set(reasons.map((reason) => reason.code));
  const missing = FALLBACK_PRESET_REASONS.filter((reason) => !known.has(reason.code));
  return [...reasons, ...missing];
}

export interface QuickReplyMeta {
  code: Exclude<QuickReplyCode, 'custom'>;
  label: string;
  shortLabel: string;
}

export const QUICK_REPLIES: QuickReplyMeta[] = [
  { code: 'coming_2_min', label: 'Coming in 2 minutes', shortLabel: '2 min' },
  { code: 'coming_5_min', label: 'Coming in 5 minutes', shortLabel: '5 min' },
  { code: 'coming_10_min', label: 'Coming in 10 minutes', shortLabel: '10 min' },
  { code: 'moved_already', label: 'Already moved it', shortLabel: 'Moved' },
];

export const QUICK_REPLY_TEXT: Record<QuickReplyCode, string> = {
  coming_2_min: 'Coming in 2 minutes!',
  coming_5_min: 'Coming in 5 minutes!',
  coming_10_min: 'Coming in 10 minutes!',
  moved_already: 'I have already moved the car.',
  custom: 'The owner replied.',
};

export function quickReplyLabel(code: QuickReplyCode | null): string | null {
  if (!code) return null;
  return QUICK_REPLY_TEXT[code] ?? null;
}

export interface VehicleTypeMeta {
  value: VehicleType;
  label: string;
  description: string;
}

export const VEHICLE_TYPES: VehicleTypeMeta[] = [
  { value: 'car', label: 'Car', description: 'Hatchback or sedan' },
  { value: 'suv', label: 'SUV', description: 'SUV or MUV' },
  { value: 'bike', label: 'Bike', description: 'Motorcycle' },
  { value: 'scooter', label: 'Scooter', description: 'Scooter' },
  { value: 'other', label: 'Other', description: 'Any other vehicle' },
];

export const VEHICLE_TYPE_LABEL: Record<VehicleType, string> = {
  car: 'Car',
  suv: 'SUV',
  bike: 'Bike',
  scooter: 'Scooter',
  other: 'Other',
};

export const CHANNEL_LABEL: Record<NotificationChannel, string> = {
  in_app: 'In-app',
  telegram: 'Telegram',
  email: 'Email',
  push: 'Phone push',
  sms_stub: 'SMS',
};

export const BRAND = {
  name: 'ParkPing',
  tagline: 'Private parking QR',
  supportEmail: 'hello@parkping.in',
};
