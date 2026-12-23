import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AlertReasonCode,
  AlertStatus,
  NotificationChannel,
  OwnerAlertItem,
  OwnerAlertReplyPreview,
  OwnerProfile,
  OwnerVehicle,
  PublicAlertStatus,
  PublicScanVehicle,
  QuickReplyCode,
  VehicleType,
} from '../../shared/types.js';
import {
  extractFirstName,
  formatPlateReadable,
  maskPlate,
} from './utils/crypto.js';
import { PRESET_REASONS } from './utils/validate.js';

export interface UserRow {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  firebase_uid: string | null;
  password_hash: string;
  telegram_chat_id: string | null;
  notify_telegram: number;
  notify_email: number;
  notify_in_app: number;
  created_at: string;
}

export interface VehicleRow {
  id: string;
  user_id: string;
  public_tag: string;
  qr_token: string;
  plate_number: string;
  vehicle_type: VehicleType;
  vehicle_label: string;
  photo_filename: string | null;
  show_owner_first_name: number;
  show_full_plate: number;
  is_active: number;
  paused_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface AlertRow {
  id: string;
  vehicle_id: string;
  reason_code: AlertReasonCode;
  message: string | null;
  scanner_hint: string | null;
  status: AlertStatus;
  quick_reply_code: QuickReplyCode | null;
  owner_reply_text: string | null;
  scanner_view_token: string;
  owner_reply_token: string;
  delivery_channels_json: string;
  created_at: string;
  replied_at: string | null;
}

export function openDatabase(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      email TEXT,
      firebase_uid TEXT,
      password_hash TEXT NOT NULL,
      telegram_chat_id TEXT,
      notify_telegram INTEGER NOT NULL DEFAULT 1,
      notify_email INTEGER NOT NULL DEFAULT 1,
      notify_in_app INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vehicles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      public_tag TEXT NOT NULL,
      qr_token TEXT NOT NULL UNIQUE,
      plate_number TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      vehicle_label TEXT NOT NULL,
      photo_filename TEXT,
      show_owner_first_name INTEGER NOT NULL DEFAULT 0,
      show_full_plate INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      paused_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_vehicles_user_id ON vehicles(user_id);
    CREATE INDEX IF NOT EXISTS idx_vehicles_qr_token ON vehicles(qr_token);

    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
      reason_code TEXT NOT NULL,
      message TEXT,
      scanner_hint TEXT,
      status TEXT NOT NULL DEFAULT 'sent',
      quick_reply_code TEXT,
      owner_reply_text TEXT,
      scanner_view_token TEXT NOT NULL,
      owner_reply_token TEXT NOT NULL UNIQUE,
      delivery_channels_json TEXT NOT NULL DEFAULT '["in_app"]',
      created_at TEXT NOT NULL,
      replied_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_alerts_vehicle_id ON alerts(vehicle_id);
    CREATE INDEX IF NOT EXISTS idx_alerts_owner_reply_token ON alerts(owner_reply_token);

    CREATE TABLE IF NOT EXISTS telegram_link_codes (
      code TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_handoffs (
      code TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );
  `);

  // Safe migration for existing databases created before firebase_uid was added.
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'firebase_uid')) {
    db.exec('ALTER TABLE users ADD COLUMN firebase_uid TEXT;');
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email));'
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid);'
  );

  return db;
}

export function toOwnerProfile(row: UserRow): OwnerProfile {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    telegramLinked: Boolean(row.telegram_chat_id),
    notifyTelegram: row.notify_telegram === 1,
    notifyEmail: row.notify_email === 1,
    notifyInApp: row.notify_in_app === 1,
    createdAt: row.created_at,
  };
}

export function toOwnerVehicle(row: VehicleRow): OwnerVehicle {
  return {
    id: row.id,
    publicTag: row.public_tag,
    qrToken: row.qr_token,
    scanPath: `/v/${row.qr_token}`,
    plateNumber: formatPlateReadable(row.plate_number),
    maskedPlate: maskPlate(row.plate_number),
    vehicleType: row.vehicle_type,
    vehicleLabel: row.vehicle_label,
    photoUrl: row.photo_filename ? `/uploads/vehicles/${row.photo_filename}` : null,
    showOwnerFirstName: row.show_owner_first_name === 1,
    showFullPlate: row.show_full_plate === 1,
    isActive: row.is_active === 1,
    pausedMessage: row.paused_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * STRICT ZERO-PII PUBLIC PROJECTION:
 * Only emits vehicle display attributes. Never emits phone, email, telegramChatId, userId, or full name.
 */
export function toPublicScanVehicle(vehicle: VehicleRow, ownerName: string): PublicScanVehicle {
  return {
    publicTag: vehicle.public_tag,
    vehicleLabel: vehicle.vehicle_label,
    vehicleType: vehicle.vehicle_type,
    displayPlate:
      vehicle.show_full_plate === 1
        ? formatPlateReadable(vehicle.plate_number)
        : maskPlate(vehicle.plate_number),
    ownerDisplayName:
      vehicle.show_owner_first_name === 1 ? extractFirstName(ownerName) : null,
    photoUrl: vehicle.photo_filename ? `/uploads/vehicles/${vehicle.photo_filename}` : null,
    isActive: vehicle.is_active === 1,
    pausedMessage: vehicle.is_active === 1 ? null : vehicle.paused_message,
    presetReasons: PRESET_REASONS.map((r) => ({ ...r })),
  };
}

export function parseChannelsJson(raw: string): NotificationChannel[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as NotificationChannel[]) : ['in_app'];
  } catch {
    return ['in_app'];
  }
}

export function toPublicAlertStatus(row: AlertRow): PublicAlertStatus {
  return {
    alertId: row.id,
    status: row.status,
    reasonCode: row.reason_code,
    quickReplyCode: row.quick_reply_code,
    ownerReplyText: row.owner_reply_text,
    createdAt: row.created_at,
    repliedAt: row.replied_at,
  };
}

export function toOwnerAlertItem(
  alert: AlertRow,
  vehicle: Pick<VehicleRow, 'vehicle_label' | 'plate_number' | 'public_tag'>
): OwnerAlertItem {
  return {
    id: alert.id,
    vehicleId: alert.vehicle_id,
    vehicleLabel: vehicle.vehicle_label,
    maskedPlate: maskPlate(vehicle.plate_number),
    publicTag: vehicle.public_tag,
    reasonCode: alert.reason_code,
    message: alert.message,
    scannerHint: alert.scanner_hint,
    status: alert.status,
    quickReplyCode: alert.quick_reply_code,
    ownerReplyText: alert.owner_reply_text,
    deliveryChannels: parseChannelsJson(alert.delivery_channels_json),
    createdAt: alert.created_at,
    repliedAt: alert.replied_at,
  };
}

export function toOwnerAlertReplyPreview(
  alert: AlertRow,
  vehicle: Pick<VehicleRow, 'vehicle_label' | 'plate_number'>
): OwnerAlertReplyPreview {
  return {
    id: alert.id,
    vehicleLabel: vehicle.vehicle_label,
    maskedPlate: maskPlate(vehicle.plate_number),
    reasonCode: alert.reason_code,
    message: alert.message,
    scannerHint: alert.scanner_hint,
    status: alert.status,
    quickReplyCode: alert.quick_reply_code,
    ownerReplyText: alert.owner_reply_text,
    createdAt: alert.created_at,
    repliedAt: alert.replied_at,
  };
}
