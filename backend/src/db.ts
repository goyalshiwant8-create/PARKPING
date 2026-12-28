import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Pool, type PoolClient } from 'pg';
import type {
  AlertReasonCode,
  AlertStatus,
  AlertVerificationType,
  CallStatus,
  NotificationChannel,
  OwnerAlertItem,
  OwnerAlertReplyPreview,
  OwnerProfile,
  OwnerVehicle,
  ParkingSpot,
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
  notify_push: number;
  notify_in_app: number;
  allow_voice_calls: number;
  auto_record_calls: number;
  created_at: string;
}

export interface PushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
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
  photo_data_url: string | null;
  show_owner_first_name: number;
  show_full_plate: number;
  is_active: number;
  paused_message: string | null;
  parked_lat: number | null;
  parked_lng: number | null;
  parked_note: string | null;
  parked_at: string | null;
  created_at: string;
  updated_at: string;
}

export type SupportReportCategory =
  | 'bug'
  | 'qr_issue'
  | 'notifications'
  | 'account'
  | 'other';

export interface SupportReportRow {
  id: string;
  user_id: string;
  user_name: string;
  user_email: string | null;
  category: SupportReportCategory;
  subject: string;
  message: string;
  page_url: string | null;
  user_agent: string | null;
  screenshot_data_url: string | null;
  status: 'open' | 'resolved';
  created_at: string;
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
  verification_type: AlertVerificationType | null;
  distance_meters: number | null;
  proof_data_url: string | null;
  proof_expires_at: string | null;
  scanner_hash: string | null;
  call_status: CallStatus | null;
  call_duration_sec: number | null;
  call_recording_data_url: string | null;
  call_recording_mime: string | null;
  recording_expires_at: string | null;
  created_at: string;
  replied_at: string | null;
}

export interface BlockedScannerRow {
  id: string;
  vehicle_id: string;
  scanner_hash: string;
  expires_at: string;
  created_at: string;
}

export type DatabaseDialect = 'sqlite' | 'postgres';

export interface RunResult {
  changes: number;
}

/**
 * Small async database abstraction used by the API layer.
 * SQL queries are written with `?` placeholders and translated to `$1..$n`
 * automatically when PostgreSQL is active.
 */
export interface Database {
  readonly dialect: DatabaseDialect;
  ready(): Promise<void>;
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface OpenDatabaseOptions {
  databaseUrl?: string | null;
  dbPath?: string;
}

const SCHEMA_SQL = `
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
    notify_push INTEGER NOT NULL DEFAULT 1,
    notify_in_app INTEGER NOT NULL DEFAULT 1,
    allow_voice_calls INTEGER NOT NULL DEFAULT 1,
    auto_record_calls INTEGER NOT NULL DEFAULT 1,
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
    photo_data_url TEXT,
    show_owner_first_name INTEGER NOT NULL DEFAULT 0,
    show_full_plate INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    paused_message TEXT,
    parked_lat DOUBLE PRECISION,
    parked_lng DOUBLE PRECISION,
    parked_note TEXT,
    parked_at TEXT,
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
    verification_type TEXT,
    distance_meters INTEGER,
    proof_data_url TEXT,
    proof_expires_at TEXT,
    scanner_hash TEXT,
    call_status TEXT,
    call_duration_sec INTEGER,
    call_recording_data_url TEXT,
    call_recording_mime TEXT,
    recording_expires_at TEXT,
    created_at TEXT NOT NULL,
    replied_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_alerts_vehicle_id ON alerts(vehicle_id);
  CREATE INDEX IF NOT EXISTS idx_alerts_owner_reply_token ON alerts(owner_reply_token);

  CREATE TABLE IF NOT EXISTS blocked_scanners (
    id TEXT PRIMARY KEY,
    vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
    scanner_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(vehicle_id, scanner_hash)
  );

  CREATE INDEX IF NOT EXISTS idx_blocked_scanners_vehicle_id ON blocked_scanners(vehicle_id);
  CREATE INDEX IF NOT EXISTS idx_blocked_scanners_expires_at ON blocked_scanners(expires_at);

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

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id);

  CREATE TABLE IF NOT EXISTS support_reports (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_name TEXT NOT NULL,
    user_email TEXT,
    category TEXT NOT NULL,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    page_url TEXT,
    user_agent TEXT,
    screenshot_data_url TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_support_reports_user_id ON support_reports(user_id);
  CREATE INDEX IF NOT EXISTS idx_support_reports_created_at ON support_reports(created_at);
`;

/** Translates SQLite-style `?` placeholders to PostgreSQL `$1..$n`. */
export function convertPlaceholders(sql: string): string {
  let result = '';
  let paramIndex = 1;
  let inSingleQuote = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (inSingleQuote) {
      result += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          result += "'";
          i += 1;
        } else {
          inSingleQuote = false;
        }
      }
      continue;
    }
    if (ch === "'") {
      inSingleQuote = true;
      result += ch;
      continue;
    }
    if (ch === '?') {
      result += `$${paramIndex}`;
      paramIndex += 1;
      continue;
    }
    result += ch;
  }

  return result;
}

class SqliteDatabase implements Database {
  readonly dialect = 'sqlite' as const;
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  async ready(): Promise<void> {
    /* SQLite is initialized synchronously in openDatabase(). */
  }

  async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    const statement = this.db.prepare(sql);
    const row = statement.get(...(params as never[]));
    return row as T | undefined;
  }

  async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
    const statement = this.db.prepare(sql);
    return statement.all(...(params as never[])) as T[];
  }

  async run(sql: string, ...params: unknown[]): Promise<RunResult> {
    const statement = this.db.prepare(sql);
    const result = statement.run(...(params as never[]));
    return { changes: Number(result.changes) };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = await fn(this);
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore if transaction was not active */
      }
      throw err;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

class PostgresDatabase implements Database {
  readonly dialect = 'postgres' as const;
  private readonly pool: Pool;
  private readonly client: PoolClient | null;
  private readyPromise: Promise<void> | null = null;

  constructor(pool: Pool, client: PoolClient | null = null) {
    this.pool = pool;
    this.client = client;
    if (!client) {
      // Start schema setup early, but allow later requests to retry if the
      // database is still waking up (e.g. Neon free tier auto-suspend).
      void this.ensureReady().catch(() => {});
    }
  }

  async ready(): Promise<void> {
    if (this.client) return;
    await this.ensureReady();
  }

  private ensureReady(): Promise<void> {
    if (this.client) return Promise.resolve();
    if (!this.readyPromise) {
      this.readyPromise = this.initSchema().catch((err) => {
        this.readyPromise = null;
        console.error('[ParkPing] PostgreSQL initialization failed (will retry on next request):', err);
        throw err;
      });
    }
    return this.readyPromise;
  }

  private get executor(): Pool | PoolClient {
    return this.client ?? this.pool;
  }

  private async initSchema(): Promise<void> {
    await this.pool.query(SCHEMA_SQL);

    const userCols = await this.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'users'`
    );
    if (!userCols.rows.some((c) => c.column_name === 'firebase_uid')) {
      await this.pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS firebase_uid TEXT');
    }
    if (!userCols.rows.some((c) => c.column_name === 'notify_push')) {
      await this.pool.query(
        'ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_push INTEGER NOT NULL DEFAULT 1'
      );
    }
    const userVoiceColumns: Array<[string, string]> = [
      [
        'allow_voice_calls',
        'ALTER TABLE users ADD COLUMN IF NOT EXISTS allow_voice_calls INTEGER NOT NULL DEFAULT 1',
      ],
      [
        'auto_record_calls',
        'ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_record_calls INTEGER NOT NULL DEFAULT 1',
      ],
    ];
    for (const [column, ddl] of userVoiceColumns) {
      if (!userCols.rows.some((c) => c.column_name === column)) {
        await this.pool.query(ddl);
      }
    }

    const vehicleCols = await this.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'vehicles'`
    );
    if (!vehicleCols.rows.some((c) => c.column_name === 'photo_data_url')) {
      await this.pool.query('ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS photo_data_url TEXT');
    }
    const vehicleParkingColumns: Array<[string, string]> = [
      ['parked_lat', 'ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS parked_lat DOUBLE PRECISION'],
      ['parked_lng', 'ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS parked_lng DOUBLE PRECISION'],
      ['parked_note', 'ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS parked_note TEXT'],
      ['parked_at', 'ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS parked_at TEXT'],
    ];
    for (const [column, ddl] of vehicleParkingColumns) {
      if (!vehicleCols.rows.some((c) => c.column_name === column)) {
        await this.pool.query(ddl);
      }
    }

    const alertCols = await this.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'alerts'`
    );
    const alertVerificationColumns: Array<[string, string]> = [
      ['verification_type', 'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS verification_type TEXT'],
      ['distance_meters', 'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS distance_meters INTEGER'],
      ['proof_data_url', 'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS proof_data_url TEXT'],
      ['proof_expires_at', 'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS proof_expires_at TEXT'],
      ['scanner_hash', 'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS scanner_hash TEXT'],
      ['call_status', 'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS call_status TEXT'],
      [
        'call_duration_sec',
        'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS call_duration_sec INTEGER',
      ],
      [
        'call_recording_data_url',
        'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS call_recording_data_url TEXT',
      ],
      [
        'call_recording_mime',
        'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS call_recording_mime TEXT',
      ],
      [
        'recording_expires_at',
        'ALTER TABLE alerts ADD COLUMN IF NOT EXISTS recording_expires_at TEXT',
      ],
    ];
    for (const [column, ddl] of alertVerificationColumns) {
      if (!alertCols.rows.some((c) => c.column_name === column)) {
        await this.pool.query(ddl);
      }
    }
    await this.pool.query(
      'CREATE INDEX IF NOT EXISTS idx_alerts_vehicle_scanner ON alerts (vehicle_id, scanner_hash)'
    );

    const supportCols = await this.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'support_reports'`
    );
    if (!supportCols.rows.some((c) => c.column_name === 'screenshot_data_url')) {
      await this.pool.query(
        'ALTER TABLE support_reports ADD COLUMN IF NOT EXISTS screenshot_data_url TEXT'
      );
    }

    await this.pool.query(
      'CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email))'
    );
    await this.pool.query(
      'CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON users (firebase_uid)'
    );
  }

  private async query(sql: string, params: unknown[], includeReady = true) {
    if (includeReady) await this.ensureReady();
    return this.executor.query(convertPlaceholders(sql), params.length > 0 ? params : undefined);
  }

  async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    const result = await this.query(sql, params);
    return result.rows[0] as T | undefined;
  }

  async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
    const result = await this.query(sql, params);
    return result.rows as T[];
  }

  async run(sql: string, ...params: unknown[]): Promise<RunResult> {
    const result = await this.query(sql, params);
    return { changes: result.rowCount ?? 0 };
  }

  async exec(sql: string): Promise<void> {
    await this.ensureReady();
    await this.executor.query(sql);
  }

  async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
    if (this.client) return fn(this);
    await this.ensureReady();
    const client = await this.pool.connect();
    const tx = new PostgresDatabase(this.pool, client);
    try {
      await client.query('BEGIN');
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* ignore rollback errors */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (this.client) return;
    await this.pool.end();
  }
}

function buildPostgresPoolConfig(databaseUrl: string) {
  let ssl: false | { rejectUnauthorized: boolean } | undefined;
  try {
    const url = new URL(databaseUrl);
    const sslMode = url.searchParams.get('sslmode')?.toLowerCase();
    const isLocal =
      url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1';
    if (sslMode === 'disable') {
      ssl = false;
    } else if (sslMode) {
      ssl = {
        rejectUnauthorized: sslMode === 'verify-ca' || sslMode === 'verify-full',
      };
    } else if (!isLocal) {
      // Free managed Postgres (Neon, Supabase, Render) requires TLS.
      ssl = { rejectUnauthorized: false };
    }
  } catch {
    ssl = undefined;
  }

  return {
    connectionString: databaseUrl,
    ssl,
    max: 5,
    idleTimeoutMillis: 15_000,
    connectionTimeoutMillis: 15_000,
  };
}

function createPostgresDatabase(databaseUrl: string): Database {
  const pool = new Pool(buildPostgresPoolConfig(databaseUrl));
  pool.on('error', (err) => {
    console.error('[ParkPing] Idle PostgreSQL client error:', err.message);
  });
  return new PostgresDatabase(pool);
}

function createSqliteDatabase(dbPath: string): Database {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec(SCHEMA_SQL);

  // Safe migrations for databases created by older ParkPing versions.
  const userCols = sqlite.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'firebase_uid')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN firebase_uid TEXT;');
  }
  if (!userCols.some((c) => c.name === 'notify_push')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN notify_push INTEGER NOT NULL DEFAULT 1;');
  }
  const sqliteUserVoiceColumns: Array<[string, string]> = [
    ['allow_voice_calls', 'INTEGER NOT NULL DEFAULT 1'],
    ['auto_record_calls', 'INTEGER NOT NULL DEFAULT 1'],
  ];
  for (const [column, definition] of sqliteUserVoiceColumns) {
    if (!userCols.some((c) => c.name === column)) {
      sqlite.exec(`ALTER TABLE users ADD COLUMN ${column} ${definition};`);
    }
  }

  const vehicleCols = sqlite.prepare('PRAGMA table_info(vehicles)').all() as Array<{
    name: string;
  }>;
  if (!vehicleCols.some((c) => c.name === 'photo_data_url')) {
    sqlite.exec('ALTER TABLE vehicles ADD COLUMN photo_data_url TEXT;');
  }
  const sqliteVehicleParkingColumns: Array<[string, string]> = [
    ['parked_lat', 'REAL'],
    ['parked_lng', 'REAL'],
    ['parked_note', 'TEXT'],
    ['parked_at', 'TEXT'],
  ];
  for (const [column, type] of sqliteVehicleParkingColumns) {
    if (!vehicleCols.some((c) => c.name === column)) {
      sqlite.exec(`ALTER TABLE vehicles ADD COLUMN ${column} ${type};`);
    }
  }

  const alertCols = sqlite.prepare('PRAGMA table_info(alerts)').all() as Array<{
    name: string;
  }>;
  const sqliteAlertVerificationColumns: Array<[string, string]> = [
    ['verification_type', 'TEXT'],
    ['distance_meters', 'INTEGER'],
    ['proof_data_url', 'TEXT'],
    ['proof_expires_at', 'TEXT'],
    ['scanner_hash', 'TEXT'],
    ['call_status', 'TEXT'],
    ['call_duration_sec', 'INTEGER'],
    ['call_recording_data_url', 'TEXT'],
    ['call_recording_mime', 'TEXT'],
    ['recording_expires_at', 'TEXT'],
  ];
  for (const [column, type] of sqliteAlertVerificationColumns) {
    if (!alertCols.some((c) => c.name === column)) {
      sqlite.exec(`ALTER TABLE alerts ADD COLUMN ${column} ${type};`);
    }
  }
  sqlite.exec(
    'CREATE INDEX IF NOT EXISTS idx_alerts_vehicle_scanner ON alerts(vehicle_id, scanner_hash);'
  );

  const supportCols = sqlite.prepare('PRAGMA table_info(support_reports)').all() as Array<{
    name: string;
  }>;
  if (!supportCols.some((c) => c.name === 'screenshot_data_url')) {
    sqlite.exec('ALTER TABLE support_reports ADD COLUMN screenshot_data_url TEXT;');
  }

  sqlite.exec(
    'CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email));'
  );
  sqlite.exec(
    'CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid);'
  );

  return new SqliteDatabase(sqlite);
}

export function openDatabase(input: string | OpenDatabaseOptions): Database {
  const options = typeof input === 'string' ? { dbPath: input } : input;
  const databaseUrl = options.databaseUrl?.trim();
  if (databaseUrl) {
    return createPostgresDatabase(databaseUrl);
  }
  const dbPath = options.dbPath ?? path.resolve(process.cwd(), './data/parkping.sqlite');
  return createSqliteDatabase(dbPath);
}

export function isUniqueViolation(err: unknown): boolean {
  const typed = err as { code?: unknown; message?: unknown };
  return (
    typed?.code === '23505' ||
    (typeof typed?.message === 'string' && typed.message.includes('UNIQUE constraint failed'))
  );
}

export function uniqueViolationDetail(err: unknown): string {
  const typed = err as {
    constraint?: unknown;
    detail?: unknown;
    message?: unknown;
  };
  return [typed?.constraint, typed?.detail, typed?.message]
    .filter((part): part is string => typeof part === 'string')
    .join(' ')
    .toLowerCase();
}

const DATABASE_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '08P01',
  '53300',
  '57P01',
  '57P02',
  '57P03',
]);

export function isDatabaseUnavailable(err: unknown): boolean {
  const typed = err as { code?: unknown; message?: unknown };
  const code = typeof typed?.code === 'string' ? typed.code : '';
  if (code && DATABASE_UNAVAILABLE_CODES.has(code)) return true;
  const message = typeof typed?.message === 'string' ? typed.message.toLowerCase() : '';
  return (
    message.includes('connection terminated') ||
    message.includes('connection timeout') ||
    message.includes('timeout expired') ||
    message.includes('connect econnrefused') ||
    message.includes('the database system is starting up')
  );
}

export const PROOF_TTL_MS = 24 * 60 * 60 * 1000;
export const CALL_RECORDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Purges expired live-camera proof blobs, expired call recordings, and expired
 * scanner mutes. Safe to run repeatedly; called on startup, hourly, and lazily
 * when reading alerts.
 */
export async function cleanupExpiredVerificationData(
  db: Database,
  now: Date = new Date()
): Promise<void> {
  const nowIso = now.toISOString();
  await db.run(
    `UPDATE alerts
     SET proof_data_url = NULL
     WHERE proof_data_url IS NOT NULL
       AND proof_expires_at IS NOT NULL
       AND proof_expires_at < ?`,
    nowIso
  );
  await db.run(
    `UPDATE alerts
     SET call_recording_data_url = NULL,
         call_recording_mime = NULL,
         recording_expires_at = NULL
     WHERE recording_expires_at IS NOT NULL
       AND recording_expires_at < ?`,
    nowIso
  );
  await db.run('DELETE FROM blocked_scanners WHERE expires_at <= ?', nowIso);
}

export function hasParkingSpot(
  vehicle: Pick<VehicleRow, 'parked_lat' | 'parked_lng'>
): boolean {
  if (vehicle.parked_lat === null || vehicle.parked_lat === undefined) return false;
  if (vehicle.parked_lng === null || vehicle.parked_lng === undefined) return false;
  return (
    Number.isFinite(Number(vehicle.parked_lat)) &&
    Number.isFinite(Number(vehicle.parked_lng))
  );
}

function vehicleParkingSpot(row: VehicleRow): ParkingSpot | null {
  if (!hasParkingSpot(row)) return null;
  return {
    lat: Number(row.parked_lat),
    lng: Number(row.parked_lng),
    note: row.parked_note ?? null,
    savedAt: row.parked_at ?? row.created_at,
  };
}

function vehiclePhotoUrl(
  row: Pick<VehicleRow, 'photo_filename' | 'photo_data_url'>
): string | null {
  if (row.photo_filename) return `/uploads/vehicles/${row.photo_filename}`;
  return row.photo_data_url ?? null;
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
    notifyPush: row.notify_push === 1,
    notifyInApp: row.notify_in_app === 1,
    allowVoiceCalls: row.allow_voice_calls !== 0,
    autoRecordCalls: row.auto_record_calls !== 0,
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
    photoUrl: vehiclePhotoUrl(row),
    showOwnerFirstName: row.show_owner_first_name === 1,
    showFullPlate: row.show_full_plate === 1,
    isActive: row.is_active === 1,
    pausedMessage: row.paused_message,
    parkingSpot: vehicleParkingSpot(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * STRICT ZERO-PII PUBLIC PROJECTION:
 * Only emits vehicle display attributes. Never emits phone, email, telegramChatId, userId, or full name.
 */
export function toPublicScanVehicle(
  vehicle: VehicleRow,
  ownerName: string,
  allowVoiceCalls = true
): PublicScanVehicle {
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
    photoUrl: vehiclePhotoUrl(vehicle),
    isActive: vehicle.is_active === 1,
    pausedMessage: vehicle.is_active === 1 ? null : vehicle.paused_message,
    requiresLocationMatch: hasParkingSpot(vehicle),
    allowVoiceCalls: Boolean(allowVoiceCalls),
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

export interface ToOwnerAlertOptions {
  isScannerMuted?: boolean;
  now?: Date;
}

function isProofActive(alert: AlertRow, nowMs: number): boolean {
  if (!alert.proof_data_url || !alert.proof_expires_at) return false;
  const expiresMs = Date.parse(alert.proof_expires_at);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

function isRecordingActive(alert: AlertRow, nowMs: number): boolean {
  if (!alert.call_recording_data_url || !alert.recording_expires_at) return false;
  const expiresMs = Date.parse(alert.recording_expires_at);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

export function toOwnerAlertItem(
  alert: AlertRow,
  vehicle: Pick<VehicleRow, 'vehicle_label' | 'plate_number' | 'public_tag'>,
  options: ToOwnerAlertOptions = {}
): OwnerAlertItem {
  const nowMs = (options.now ?? new Date()).getTime();
  const distance = alert.distance_meters;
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
    verificationType: alert.verification_type ?? null,
    distanceMeters:
      distance === null || distance === undefined || !Number.isFinite(Number(distance))
        ? null
        : Math.round(Number(distance)),
    hasProof: isProofActive(alert, nowMs),
    proofExpiresAt: alert.proof_expires_at ?? null,
    callStatus: alert.call_status ?? null,
    callDurationSec:
      alert.call_duration_sec === null || alert.call_duration_sec === undefined
        ? null
        : Number(alert.call_duration_sec),
    hasRecording: isRecordingActive(alert, nowMs),
    recordingExpiresAt: isRecordingActive(alert, nowMs)
      ? (alert.recording_expires_at ?? null)
      : null,
    isScannerMuted: Boolean(options.isScannerMuted),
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
