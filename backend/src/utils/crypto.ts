import crypto from 'node:crypto';

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

interface SessionPayload {
  sub: string;
  iat: number;
  exp: number;
}

export function signSessionToken(userId: string, secret: string): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    sub: userId,
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifySessionToken(token: string, secret: string): string | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;

  const encodedPayload = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as Partial<SessionPayload>;
    if (typeof parsed.sub !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed.sub;
  } catch {
    return null;
  }
}

export function generateOpaqueToken(byteLength = 16): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}

export function generatePublicTag(): string {
  return `PK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function generateLinkCode(): string {
  // 8 random bytes (64 bits) so the unauthenticated webhook cannot be brute-forced.
  return `LINK-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

export function normalizePhone(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return null;

  if (cleaned.startsWith('+')) {
    const digits = cleaned.slice(1);
    if (!/^\d{10,15}$/.test(digits)) return null;
    return `+${digits}`;
  }

  if (!/^\d{10,15}$/.test(cleaned)) return null;

  if (cleaned.length === 11 && cleaned.startsWith('0')) {
    return `+91${cleaned.slice(1)}`;
  }
  if (cleaned.length === 10) {
    return `+91${cleaned}`;
  }
  return `+${cleaned}`;
}

export function normalizePlate(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function formatPlateReadable(normalizedPlate: string): string {
  // Indian plate style e.g. DL01AB1234 -> DL 01 AB 1234 when matching pattern
  const match = /^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{1,4})$/.exec(normalizedPlate);
  if (match) {
    return `${match[1]} ${match[2]} ${match[3]} ${match[4]}`;
  }
  return normalizedPlate;
}

export function maskPlate(normalizedPlate: string): string {
  const clean = normalizePlate(normalizedPlate);
  if (clean.length <= 4) {
    return `${clean.slice(0, 1)}•••${clean.slice(-1)}`;
  }
  const prefix = clean.slice(0, 2);
  const suffix = clean.slice(-4);
  return `${prefix} •• •• ${suffix}`;
}

export function extractFirstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0];
  return first || 'Owner';
}
