import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';

export interface SessionData {
  id: string;
  admin_logged_in: boolean;
  admin_username?: string;
  admin_role?: string;
  csrfToken: string;
  flashes: Array<{ category: string; message: string }>;
  createdAt: number;
  lastSeenAt: number;
}

const COOKIE_NAME = 'civicfix_sid';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessionStore = new Map<string, SessionData>();

// Ephemeral in-memory fallback when SECRET_KEY env var is unset
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const configured = (process.env.SECRET_KEY || process.env.CIVICFIX_SECRET_KEY || '').trim();
  return configured || EPHEMERAL_SECRET;
}

function signSessionId(sid: string): string {
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(sid).digest('base64url');
  return `${sid}.${sig}`;
}

function verifySignedSessionId(rawToken: string): string | null {
  const dot = rawToken.indexOf('.');
  if (dot <= 0) return null;
  const sid = rawToken.slice(0, dot);
  const sig = rawToken.slice(dot + 1);
  if (!sid || !sig) return null;

  const expected = crypto.createHmac('sha256', getSessionSecret()).update(sid).digest('base64url');
  const bufSig = Buffer.from(sig, 'utf8');
  const bufExp = Buffer.from(expected, 'utf8');
  if (bufSig.length !== bufExp.length) return null;
  return crypto.timingSafeEqual(bufSig, bufExp) ? sid : null;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function createEmptySession(): SessionData {
  return {
    id: crypto.randomBytes(24).toString('hex'),
    admin_logged_in: false,
    csrfToken: crypto.randomBytes(24).toString('hex'),
    flashes: [],
    createdAt: Date.now(),
    lastSeenAt: Date.now(),
  };
}

function isRequestSecure(req: Request): boolean {
  if (req.secure) return true;
  const fwdProto = (req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  return fwdProto === 'https';
}

export function writeSessionCookie(req: Request, res: Response, sess: SessionData) {
  const token = signSessionId(sess.id);
  const secure = isRequestSecure(req);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response) {
  const secure = isRequestSecure(req);
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function attachSession(req: Request, res: Response, next: NextFunction) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[COOKIE_NAME];
  let sess: SessionData | undefined;

  if (rawToken) {
    const sid = verifySignedSessionId(rawToken);
    if (sid) {
      const existing = sessionStore.get(sid);
      if (existing && Date.now() - existing.lastSeenAt < SESSION_TTL_MS) {
        existing.lastSeenAt = Date.now();
        sess = existing;
      } else if (existing) {
        sessionStore.delete(sid);
      }
    }
  }

  if (!sess) {
    sess = createEmptySession();
    sessionStore.set(sess.id, sess);
    writeSessionCookie(req, res, sess);
  }

  req.sessionData = sess;
  next();
}

export function rotateSession(req: Request, res: Response, updates: Partial<SessionData>) {
  const old = req.sessionData;
  if (old) {
    sessionStore.delete(old.id);
  }
  const fresh = createEmptySession();
  Object.assign(fresh, updates, {
    id: fresh.id,
    csrfToken: crypto.randomBytes(24).toString('hex'),
  });
  sessionStore.set(fresh.id, fresh);
  req.sessionData = fresh;
  writeSessionCookie(req, res, fresh);
}

export function verifyOriginOrCsrf(req: Request): boolean {
  const expectedHost = (req.get('x-forwarded-host') || req.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const origin = req.get('origin');
  const referer = req.get('referer');

  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.host.toLowerCase() !== expectedHost) return false;
    } catch {
      return false;
    }
  } else if (referer) {
    try {
      const parsed = new URL(referer);
      if (parsed.host.toLowerCase() !== expectedHost) return false;
    } catch {
      return false;
    }
  }

  const token =
    (typeof req.body?._csrf === 'string' && req.body._csrf) ||
    req.get('x-csrf-token') ||
    '';
  const expectedToken = req.sessionData?.csrfToken || '';
  if (!token || !expectedToken) {
    return false;
  }

  const a = Buffer.from(token, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

// Simple in-memory login rate limiter
const loginFailures = new Map<string, { count: number; resetAt: number }>();

export function checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= 10) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginFailure(ip: string) {
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const entry = loginFailures.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginFailures.set(ip, { count: 1, resetAt: now + windowMs });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(ip: string) {
  loginFailures.delete(ip);
}

export function resetLoginRateLimitsForTests() {
  loginFailures.clear();
}

declare global {
  namespace Express {
    interface Request {
      sessionData: SessionData;
    }
  }
}
