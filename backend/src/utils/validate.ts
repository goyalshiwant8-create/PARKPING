import { z } from 'zod';

export const VEHICLE_TYPES = ['car', 'suv', 'bike', 'scooter', 'other'] as const;

export const SCANNER_ALERT_REASON_CODES = [
  'blocking_exit',
  'lights_on',
  'window_open',
  'tow_warning',
  'emergency',
  'other',
] as const;

export const ALERT_REASON_CODES = [...SCANNER_ALERT_REASON_CODES, 'voice_call'] as const;

export const SUPPORT_CATEGORIES = [
  'bug',
  'qr_issue',
  'notifications',
  'account',
  'other',
] as const;

export const QUICK_REPLY_CODES = [
  'coming_2_min',
  'coming_5_min',
  'coming_10_min',
  'moved_already',
  'custom',
] as const;

export const PRESET_REASONS = [
  { code: 'blocking_exit', label: 'Your vehicle is blocking my exit', urgent: true },
  { code: 'emergency', label: 'Urgent — need to move vehicle immediately', urgent: true },
  { code: 'tow_warning', label: 'No-parking / tow warning nearby', urgent: true },
  { code: 'lights_on', label: 'Vehicle headlights or cabin lights are on', urgent: false },
  { code: 'window_open', label: 'Window or door appears open', urgent: false },
  { code: 'other', label: 'Other parking notice', urgent: false },
] as const;

export const QUICK_REPLY_LABELS: Record<
  Exclude<(typeof QUICK_REPLY_CODES)[number], 'custom'>,
  string
> = {
  coming_2_min: 'Coming in 2 minutes!',
  coming_5_min: 'On my way — will move in 5 minutes.',
  coming_10_min: 'Coming in about 10 minutes, sorry for the wait.',
  moved_already: 'I have moved the vehicle now.',
};

export function parseFormBoolean(value: unknown, defaultValue = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  return defaultValue;
}

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  phone: z.string().trim().min(10, 'Valid mobile number required').max(20),
  password: z.string().min(4, 'Password or PIN must be at least 4 characters').max(128),
  email: z
    .string()
    .trim()
    .email('Invalid email address')
    .optional()
    .or(z.literal(''))
    .transform((v) => (v ? v : undefined)),
  telegramChatId: z
    .string()
    .trim()
    .regex(/^-?\d{4,20}$/, 'Telegram Chat ID must be numeric')
    .optional()
    .or(z.literal(''))
    .transform((v) => (v ? v : undefined)),
});

export const loginSchema = z.object({
  phone: z.string().trim().min(10).max(20),
  password: z.string().min(1).max(128),
});

export const firebaseLoginSchema = z.object({
  idToken: z.string().trim().min(20, 'Firebase ID token is required').max(4096),
  handoffCode: z.string().trim().min(10).max(128).optional(),
});

export const handoffStartSchema = z.object({
  email: z.string().trim().email('Valid email address required').max(160),
});

export const updatePreferencesSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().email().nullable().optional(),
  telegramChatId: z
    .string()
    .trim()
    .regex(/^-?\d{4,20}$/, 'Telegram Chat ID must be numeric')
    .nullable()
    .optional(),
  notifyTelegram: z.boolean().optional(),
  notifyEmail: z.boolean().optional(),
  notifyPush: z.boolean().optional(),
  notifyInApp: z.boolean().optional(),
  allowVoiceCalls: z.boolean().optional(),
  autoRecordCalls: z.boolean().optional(),
});

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().trim().url('Invalid push subscription endpoint').max(2048),
  keys: z.object({
    p256dh: z.string().trim().min(16, 'Invalid p256dh key').max(512),
    auth: z.string().trim().min(8, 'Invalid auth secret').max(512),
  }),
  expirationTime: z.number().nullable().optional(),
});

export const createVehicleSchema = z.object({
  plateNumber: z
    .string()
    .trim()
    .min(4, 'Vehicle plate number must be at least 4 characters')
    .max(20),
  vehicleType: z.enum(VEHICLE_TYPES).default('car'),
  vehicleLabel: z
    .string()
    .trim()
    .min(2, 'Vehicle description/label is required (e.g. White Swift)')
    .max(80),
  showOwnerFirstName: z.boolean().default(false),
  showFullPlate: z.boolean().default(false),
});

export const updateVehicleSchema = z.object({
  plateNumber: z.string().trim().min(4).max(20).optional(),
  vehicleType: z.enum(VEHICLE_TYPES).optional(),
  vehicleLabel: z.string().trim().min(2).max(80).optional(),
  showOwnerFirstName: z.boolean().optional(),
  showFullPlate: z.boolean().optional(),
  isActive: z.boolean().optional(),
  pausedMessage: z.string().trim().max(200).nullable().optional(),
});

export const saveParkingSpotSchema = z.object({
  lat: z
    .number({ invalid_type_error: 'Latitude must be a number' })
    .finite('Latitude must be finite')
    .min(-90, 'Latitude must be between -90 and 90')
    .max(90, 'Latitude must be between -90 and 90'),
  lng: z
    .number({ invalid_type_error: 'Longitude must be a number' })
    .finite('Longitude must be finite')
    .min(-180, 'Longitude must be between -180 and 180')
    .max(180, 'Longitude must be between -180 and 180'),
  note: z
    .string()
    .trim()
    .max(120, 'Note cannot exceed 120 characters')
    .nullable()
    .optional(),
});

export const createScanAlertSchema = z.object({
  reasonCode: z.enum(SCANNER_ALERT_REASON_CODES),
  message: z
    .string()
    .trim()
    .max(280, 'Message cannot exceed 280 characters')
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  scannerHint: z
    .string()
    .trim()
    .max(80, 'Hint cannot exceed 80 characters')
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
});

export const submitSupportReportSchema = z.object({
  category: z.enum(SUPPORT_CATEGORIES, {
    errorMap: () => ({ message: 'Please choose a valid support category' }),
  }),
  subject: z
    .string()
    .trim()
    .min(3, 'Subject must be at least 3 characters')
    .max(100, 'Subject cannot exceed 100 characters'),
  message: z
    .string()
    .trim()
    .min(10, 'Message must be at least 10 characters')
    .max(1500, 'Message cannot exceed 1500 characters'),
  pageUrl: z
    .string()
    .trim()
    .max(300, 'Page URL cannot exceed 300 characters')
    .optional()
    .or(z.literal(''))
    .transform((v) => (v ? v : undefined)),
});

export const replyToAlertSchema = z
  .object({
    quickReplyCode: z.enum(QUICK_REPLY_CODES),
    customReply: z.string().trim().max(240).optional(),
    ownerReplyToken: z.string().trim().min(10).max(128).optional(),
  })
  .refine(
    (data) => data.quickReplyCode !== 'custom' || (data.customReply && data.customReply.length > 0),
    {
      message: 'customReply is required when quickReplyCode is "custom"',
      path: ['customReply'],
    }
  );
