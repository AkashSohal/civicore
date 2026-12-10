import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Ignore on runtimes where setDefaultResultOrder is unsupported
}

export interface UserRecord {
  id: number;
  username: string;
  name?: string | null;
  email?: string | null;
  password_hash: string;
  role: 'admin' | 'staff';
  created_at: string;
}

export interface ComplaintRecord {
  id: number;
  complaint_id: string;
  citizen_name: string;
  mobile_number?: string | null;
  category: string;
  description: string;
  location_name: string;
  latitude: number | null;
  longitude: number | null;
  status: string;
  priority: string;
  main_issue_id?: string | null;
  severity?: string | null;
  safety_impact?: string | null;
  priority_score?: number | null;
  created_at: string;
  issue_id?: string | null;
  status_updated_at?: string | null;
  latest_update_note?: string | null;
  image_paths: string[];
  relation_type?: string;
  linked_at?: string;
  issue_priority_score?: number | null;
  issue_priority_label?: string | null;
  first_image?: string | null;
  first_image_url?: string | null;
}

export interface MainIssueRecord {
  id: number;
  issue_id: string;
  category: string;
  title: string;
  description: string;
  location_name: string;
  latitude: number | null;
  longitude: number | null;
  status: string;
  severity: string;
  safety_impact: string;
  priority_score: number;
  priority_label: string;
  report_count: number;
  representative_complaint_id: string | null;
  created_at: string;
  updated_at: string;
  status_updated_at?: string | null;
  admin_notes?: string | null;
  linked_reports?: number;
  relation_type?: string;
  representative_description?: string;
  unresolved_days?: number;
  breakdown?: unknown;
}

export interface IssueComplaintLinkRecord {
  id: number;
  issue_id: string;
  complaint_id: string;
  relation_type: string;
  linked_at: string;
}

export interface DuplicateMatchRecord {
  id: number;
  source_complaint_id: string;
  source_issue_id: string;
  target_issue_id: string;
  category_score: number;
  location_score: number;
  description_score: number;
  distance_meters: number | null;
  combined_score: number;
  classification: string;
  status: string;
  created_at: string;
  reviewed_at?: string | null;
  source_category?: string;
  source_description?: string;
  source_location?: string;
  target_title?: string;
  target_category?: string;
  target_location?: string;
  target_report_count?: number;
  related_complaint_ids?: string;
  related_complaint_ids_list?: string[];
}

export interface IssueUpdateRecord {
  id: number;
  issue_id: string;
  complaint_id: string | null;
  old_status: string | null;
  new_status: string;
  note: string | null;
  updated_by: string;
  updated_at: string;
}

export interface ComplaintImageInfo {
  path: string;
  url: string;
  filename: string;
}

export interface IssueWithDetails extends MainIssueRecord {
  complaints: ComplaintRecord[];
  report_count_actual: number;
  suggestions: DuplicateMatchRecord[];
  latest_update: IssueUpdateRecord | null;
  photos: Array<{
    complaint_id: string;
    filename: string;
    url: string;
    path: string;
  }>;
}

let _sb: SupabaseClient | null = null;
let _sbCacheKey = '';
let _supabaseFallback = false;

function stripQuotes(val: string): string {
  const t = val.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function isValidSupabaseUrl(raw: string): boolean {
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (
    lower.includes('your-project') ||
    lower.includes('your_project') ||
    lower.includes('your_supabase') ||
    lower.includes('example.supabase.co') ||
    lower.includes('placeholder')
  ) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function getSupabaseConfig(): { url: string; key: string; bucket: string } {
  const url = stripQuotes(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = stripQuotes(
    process.env.SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  );
  const bucket = stripQuotes(process.env.SUPABASE_BUCKET || 'civicfix-images') || 'civicfix-images';
  return { url, key, bucket };
}

function getSupabaseBucket(): string {
  return getSupabaseConfig().bucket;
}

export function isSupabaseConfigured(): boolean {
  if (_supabaseFallback) return false;
  const { url, key } = getSupabaseConfig();
  return Boolean(key && isValidSupabaseUrl(url));
}

export function getSupabase(): SupabaseClient | null {
  if (_supabaseFallback) return null;
  const { url, key } = getSupabaseConfig();
  if (!key || !isValidSupabaseUrl(url)) return null;
  const cacheKey = `${url}::${key}`;
  if (_sb && _sbCacheKey === cacheKey) return _sb;
  _sb = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  _sbCacheKey = cacheKey;
  return _sb;
}

// In-memory fallback store (used when SUPABASE_URL/SUPABASE_KEY are not configured or unreachable)
const memUsers: UserRecord[] = [];
const memComplaints: ComplaintRecord[] = [];
const memMainIssues: MainIssueRecord[] = [];
const memLinks: IssueComplaintLinkRecord[] = [];
const memDuplicates: DuplicateMatchRecord[] = [];
const memUpdates: IssueUpdateRecord[] = [];

let userSeq = 1;
let complaintSeq = 1;
let issueSeq = 1;
let linkSeq = 1;
let dupSeq = 1;
let updateSeq = 1;

export function resetMemoryStoreForTests() {
  _supabaseFallback = false;
  _sb = null;
  _sbCacheKey = '';
  memUsers.length = 0;
  memComplaints.length = 0;
  memMainIssues.length = 0;
  memLinks.length = 0;
  memDuplicates.length = 0;
  memUpdates.length = 0;
  userSeq = 1;
  complaintSeq = 1;
  issueSeq = 1;
  linkSeq = 1;
  dupSeq = 1;
  updateSeq = 1;
}

function nowIso(): string {
  return new Date().toISOString();
}

function toFloat(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isNaN(num) ? null : num;
}

function normalizeComplaint(row: Record<string, unknown>): ComplaintRecord {
  const imagePaths = Array.isArray(row.image_paths)
    ? row.image_paths.filter((p): p is string => typeof p === 'string')
    : [];
  return {
    ...(row as unknown as ComplaintRecord),
    latitude: toFloat(row.latitude),
    longitude: toFloat(row.longitude),
    priority_score: toFloat(row.priority_score),
    image_paths: imagePaths,
  };
}

function normalizeIssue(row: Record<string, unknown>): MainIssueRecord {
  return {
    ...(row as unknown as MainIssueRecord),
    latitude: toFloat(row.latitude),
    longitude: toFloat(row.longitude),
    priority_score: Number(row.priority_score ?? 0),
    report_count: Number(row.report_count ?? 1),
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `node_scrypt$${salt}$${derived}`;
}

export function verifyPasswordHash(password: string, storedHash: string): boolean {
  if (!storedHash || !password) return false;

  // Format 1: node_scrypt$<salt>$<hex>
  if (storedHash.startsWith('node_scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [, salt, keyHex] = parts;
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
  }

  // Format 2: Werkzeug pbkdf2:sha256[:iterations]$salt$hex
  if (storedHash.startsWith('pbkdf2:sha256')) {
    const [method, salt, hexDigest] = storedHash.split('$');
    if (!salt || !hexDigest) return false;
    const iterPart = method.split(':')[2];
    const iterations = iterPart ? parseInt(iterPart, 10) : 600000;
    const derived = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
    const expected = Buffer.from(hexDigest, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }

  // Format 3: Werkzeug scrypt:N:r:p$salt$hex
  if (storedHash.startsWith('scrypt:')) {
    const [method, salt, hexDigest] = storedHash.split('$');
    if (!salt || !hexDigest) return false;
    const [, nStr, rStr, pStr] = method.split(':');
    const N = parseInt(nStr || '32768', 10);
    const r = parseInt(rStr || '8', 10);
    const p = parseInt(pStr || '1', 10);
    const derived = crypto.scryptSync(password, salt, 64, {
      N,
      r,
      p,
      maxmem: 128 * N * r * 2,
    });
    const expected = Buffer.from(hexDigest, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }

  return false;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Burn constant work
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

async function ensureStorageBucket(sb: SupabaseClient) {
  const bucket = getSupabaseBucket();
  try {
    const { data, error } = await sb.storage.getBucket(bucket);
    if (!error && data) return;
    await sb.storage.createBucket(bucket, { public: false });
  } catch {
    // Non-fatal: bucket creation may require admin privileges or already exist
  }
}

export async function initDb(): Promise<{ backend: 'supabase' | 'memory'; warning?: string }> {
  _supabaseFallback = false;
  const { url, key } = getSupabaseConfig();
  if (!url && !key) {
    return { backend: 'memory' };
  }
  if (!isValidSupabaseUrl(url) || !key) {
    _supabaseFallback = true;
    return {
      backend: 'memory',
      warning: 'SUPABASE_URL or SUPABASE_KEY is invalid or incomplete; using in-memory storage.',
    };
  }

  const sb = getSupabase();
  if (!sb) {
    return { backend: 'memory' };
  }

  try {
    const { error } = await sb.from('users').select('id').limit(1);
    if (error) {
      const detail = error.details || error.message || 'Unknown Supabase error';
      throw new Error(detail);
    }
    await ensureStorageBucket(sb);
    return { backend: 'supabase' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown Supabase connection error';
    _supabaseFallback = true;
    _sb = null;
    _sbCacheKey = '';
    console.warn(`[CivicFix] Supabase unavailable (${msg.split('\n')[0]}); using in-memory storage fallback.`);
    return { backend: 'memory', warning: msg };
  }
}

// =========================
// AUTH & ADMIN SETUP
// =========================

export function hasEnvAdminPasscode(): boolean {
  return Boolean((process.env.ADMIN_PASSWORD || '').trim());
}

export async function hasAnyAdminUser(): Promise<boolean> {
  if (hasEnvAdminPasscode()) return true;
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('users')
      .select('id')
      .eq('role', 'admin')
      .limit(1);
    if (!error && data && data.length > 0) return true;
    return false;
  }
  return memUsers.some((u) => u.role === 'admin');
}

export async function claimInitialAdmin(
  username: string,
  password: string
): Promise<{ ok: boolean; error?: string }> {
  if (hasEnvAdminPasscode()) {
    return { ok: false, error: 'Admin account is managed by environment configuration.' };
  }
  const cleanUser = username.trim();
  if (!cleanUser || cleanUser.length < 3 || cleanUser.length > 40 || !/^[a-zA-Z0-9_.-]+$/.test(cleanUser)) {
    return { ok: false, error: 'Username must be 3-40 alphanumeric characters.' };
  }
  if (!password || password.length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters long.' };
  }

  const alreadyExists = await hasAnyAdminUser();
  if (alreadyExists) {
    return { ok: false, error: 'Admin setup has already been completed.' };
  }

  const passwordHash = hashPassword(password);
  const sb = getSupabase();
  if (sb) {
    const { error } = await sb.from('users').insert({
      username: cleanUser,
      name: 'Administrator',
      password_hash: passwordHash,
      role: 'admin',
      created_at: nowIso(),
    });
    if (error) {
      return { ok: false, error: 'Could not save admin account. Please check database setup.' };
    }
    return { ok: true };
  }

  memUsers.push({
    id: userSeq++,
    username: cleanUser,
    name: 'Administrator',
    password_hash: passwordHash,
    role: 'admin',
    created_at: nowIso(),
  });
  return { ok: true };
}

export async function getUserByUsername(username: string): Promise<UserRecord | null> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('users')
      .select('*')
      .eq('username', username)
      .limit(1);
    if (error) throw new Error('Database error fetching user', { cause: error });
    return (data?.[0] as UserRecord) ?? null;
  }
  return memUsers.find((u) => u.username === username) ?? null;
}

export async function verifyUser(username: string, password: string): Promise<UserRecord | null> {
  const envPass = (process.env.ADMIN_PASSWORD || '').trim();
  const envUser = (process.env.ADMIN_USERNAME || 'admin').trim() || 'admin';
  if (envPass) {
    if (timingSafeEqualString(username, envUser) && timingSafeEqualString(password, envPass)) {
      return {
        id: 0,
        username: envUser,
        name: 'Administrator',
        password_hash: '',
        role: 'admin',
        created_at: nowIso(),
      };
    }
    return null;
  }

  const user = await getUserByUsername(username);
  if (!user) return null;
  return verifyPasswordHash(password, user.password_hash) ? user : null;
}

// =========================
// STORAGE & IMAGES
// =========================

export function isSafeHttpOrLocalUrl(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('/uploads/') || url.startsWith('/static/')) {
    return !url.includes('..');
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function uploadComplaintImage(
  fileBytes: Buffer,
  storagePath: string,
  contentType: string,
  uploadsDir: string,
  options: { upsert?: boolean } = {}
): Promise<string> {
  const sb = getSupabase();
  if (sb) {
    const { error } = await sb.storage
      .from(getSupabaseBucket())
      .upload(storagePath, fileBytes, {
        contentType: contentType || 'application/octet-stream',
        upsert: Boolean(options.upsert),
      });
    if (error) {
      throw new Error('Failed to upload image to Supabase Storage', { cause: error });
    }
    return storagePath;
  }

  const fileName = path.basename(storagePath);
  const resolved = path.resolve(uploadsDir, fileName);
  const baseWithSep = path.resolve(uploadsDir) + path.sep;
  if (!resolved.startsWith(baseWithSep)) {
    throw new Error('Invalid upload path');
  }
  fs.writeFileSync(resolved, fileBytes);
  return fileName;
}

export async function getSignedImageUrl(storagePath: string, expiresIn = 3600): Promise<string> {
  if (!storagePath) return '';
  if (storagePath.startsWith('/uploads/') || storagePath.startsWith('/static/')) {
    return storagePath;
  }

  const sb = getSupabase();
  if (sb) {
    try {
      const { data, error } = await sb.storage
        .from(getSupabaseBucket())
        .createSignedUrl(storagePath, expiresIn);
      if (!error && data?.signedUrl && isSafeHttpOrLocalUrl(data.signedUrl)) {
        return data.signedUrl;
      }
    } catch {
      // fall through to public URL check
    }
    try {
      const { data } = sb.storage.from(getSupabaseBucket()).getPublicUrl(storagePath);
      if (data?.publicUrl && isSafeHttpOrLocalUrl(data.publicUrl)) {
        return data.publicUrl;
      }
    } catch {
      // fall through
    }
    if (storagePath.endsWith('DEMO_PLACEHOLDER_SAMPLE_NOT_REAL_EVIDENCE.png')) {
      return '/static/images/demo_placeholder.png';
    }
    return '';
  }

  const cleanName = path.basename(storagePath);
  return `/uploads/${encodeURIComponent(cleanName)}`;
}

export async function getImagesForComplaint(complaintId: string): Promise<ComplaintImageInfo[]> {
  const complaint = await getComplaintById(complaintId);
  if (!complaint) return [];
  const paths = (complaint.image_paths || []).filter(Boolean);
  const out: ComplaintImageInfo[] = [];
  for (const pth of paths) {
    const url = await getSignedImageUrl(pth);
    out.push({
      path: pth,
      url,
      filename: path.basename(pth),
    });
  }
  return out;
}

export async function appendComplaintImages(complaintId: string, storagePaths: string[]) {
  if (!storagePaths || storagePaths.length === 0) return;
  const complaint = await getComplaintById(complaintId);
  const existing = complaint?.image_paths || [];
  const merged = [...existing, ...storagePaths.filter(Boolean)];

  const sb = getSupabase();
  if (sb) {
    const { error } = await sb
      .from('complaints')
      .update({ image_paths: merged })
      .eq('complaint_id', complaintId);
    if (error) throw new Error('Failed to update complaint images', { cause: error });
    return;
  }

  const mem = memComplaints.find((c) => c.complaint_id === complaintId);
  if (mem) mem.image_paths = merged;
}

// =========================
// COMPLAINTS
// =========================

export async function generateComplaintId(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `CF-${year}-`;
  const sb = getSupabase();

  let ids: string[] = [];
  if (sb) {
    const { data, error } = await sb
      .from('complaints')
      .select('complaint_id')
      .like('complaint_id', `${prefix}%`)
      .order('id', { ascending: false })
      .limit(50);
    if (error) throw new Error('Failed to generate complaint ID', { cause: error });
    ids = (data || []).map((r) => String(r.complaint_id));
  } else {
    ids = memComplaints
      .filter((c) => c.complaint_id.startsWith(prefix))
      .map((c) => c.complaint_id);
  }

  let maxNumber = 0;
  for (const id of ids) {
    const parts = id.split('-');
    const parsed = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(parsed) && parsed > maxNumber) maxNumber = parsed;
  }
  return `${prefix}${String(maxNumber + 1).padStart(4, '0')}`;
}

export async function createComplaint(
  data: Partial<ComplaintRecord> & {
    complaint_id: string;
    citizen_name: string;
    category: string;
    description: string;
    location_name: string;
  }
): Promise<string> {
  const created = data.created_at || nowIso();
  const payload = {
    complaint_id: data.complaint_id,
    citizen_name: data.citizen_name,
    mobile_number: data.mobile_number ?? null,
    category: data.category,
    description: data.description,
    location_name: data.location_name,
    latitude: toFloat(data.latitude),
    longitude: toFloat(data.longitude),
    status: data.status || 'Pending',
    priority: data.priority || 'Normal',
    main_issue_id: data.main_issue_id ?? null,
    severity: data.severity ?? null,
    safety_impact: data.safety_impact ?? null,
    priority_score: data.priority_score ?? null,
    created_at: created,
    issue_id: data.issue_id ?? null,
    status_updated_at: data.status_updated_at || created,
    latest_update_note: data.latest_update_note ?? null,
    image_paths: Array.isArray(data.image_paths) ? [...data.image_paths] : [],
  };

  const sb = getSupabase();
  if (sb) {
    const { error } = await sb.from('complaints').insert(payload);
    if (error) throw new Error('Failed to create complaint', { cause: error });
    return data.complaint_id;
  }

  memComplaints.push({
    id: complaintSeq++,
    ...payload,
  });
  return data.complaint_id;
}

export async function getComplaintById(complaintId: string): Promise<ComplaintRecord | null> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('complaints')
      .select('*')
      .eq('complaint_id', complaintId)
      .limit(1);
    if (error) throw new Error('Failed to fetch complaint', { cause: error });
    return data?.[0] ? normalizeComplaint(data[0]) : null;
  }
  const found = memComplaints.find((c) => c.complaint_id === complaintId);
  return found ? normalizeComplaint(found as unknown as Record<string, unknown>) : null;
}

export async function getStats() {
  const sb = getSupabase();
  if (sb) {
    const totalRes = await sb.from('complaints').select('id', { count: 'exact', head: true });
    const issueCountRes = await sb.from('main_issues').select('id', { count: 'exact', head: true });
    const total = totalRes.count ?? 0;
    const issueCount = issueCountRes.count ?? 0;

    if (issueCount > 0) {
      const [resR, pendR, highR] = await Promise.all([
        sb.from('main_issues').select('id', { count: 'exact', head: true }).eq('status', 'Resolved'),
        sb.from('main_issues').select('id', { count: 'exact', head: true }).in('status', ['Pending', 'In Progress']),
        sb.from('main_issues').select('id', { count: 'exact', head: true }).in('priority_label', ['High', 'Critical']).in('status', ['Pending', 'In Progress']),
      ]);
      return {
        total,
        resolved: resR.count ?? 0,
        pending: pendR.count ?? 0,
        high_priority: highR.count ?? 0,
      };
    }

    const [resR, pendR, highR] = await Promise.all([
      sb.from('complaints').select('id', { count: 'exact', head: true }).eq('status', 'Resolved'),
      sb.from('complaints').select('id', { count: 'exact', head: true }).neq('status', 'Resolved'),
      sb.from('complaints').select('id', { count: 'exact', head: true }).in('priority', ['High', 'Critical']).neq('status', 'Resolved'),
    ]);
    return {
      total,
      resolved: resR.count ?? 0,
      pending: pendR.count ?? 0,
      high_priority: highR.count ?? 0,
    };
  }

  const total = memComplaints.length;
  if (memMainIssues.length > 0) {
    return {
      total,
      resolved: memMainIssues.filter((i) => i.status === 'Resolved').length,
      pending: memMainIssues.filter((i) => i.status === 'Pending' || i.status === 'In Progress').length,
      high_priority: memMainIssues.filter(
        (i) =>
          (i.priority_label === 'High' || i.priority_label === 'Critical') &&
          (i.status === 'Pending' || i.status === 'In Progress')
      ).length,
    };
  }
  return {
    total,
    resolved: memComplaints.filter((c) => c.status === 'Resolved').length,
    pending: memComplaints.filter((c) => c.status !== 'Resolved').length,
    high_priority: memComplaints.filter(
      (c) => (c.priority === 'High' || c.priority === 'Critical') && c.status !== 'Resolved'
    ).length,
  };
}

// =========================
// ISSUES
// =========================

export async function generateIssueId(): Promise<string> {
  const sb = getSupabase();
  let rows: Array<{ issue_id: string }> = [];
  if (sb) {
    const { data, error } = await sb
      .from('main_issues')
      .select('issue_id')
      .like('issue_id', 'ISSUE-%')
      .order('id', { ascending: false })
      .limit(50);
    if (error) throw new Error('Failed to generate issue ID', { cause: error });
    rows = data || [];
  } else {
    rows = [...memMainIssues];
  }

  let maxNumber = 0;
  for (const r of rows) {
    if (!/^ISSUE-\d+$/.test(r.issue_id)) continue;
    const parts = r.issue_id.split('-');
    const parsed = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(parsed) && parsed > maxNumber) maxNumber = parsed;
  }
  return `ISSUE-${String(maxNumber + 1).padStart(3, '0')}`;
}

export async function createIssue(
  data: Partial<MainIssueRecord> & {
    issue_id: string;
    category: string;
    title: string;
    description: string;
    location_name: string;
    representative_complaint_id: string;
    created_at: string;
    updated_at: string;
  }
): Promise<string> {
  const payload = {
    issue_id: data.issue_id,
    category: data.category,
    title: data.title,
    description: data.description,
    location_name: data.location_name,
    latitude: toFloat(data.latitude),
    longitude: toFloat(data.longitude),
    status: data.status || 'Pending',
    severity: data.severity || 'Medium',
    safety_impact: data.safety_impact || 'Medium',
    priority_score: Number(data.priority_score ?? 0),
    priority_label: data.priority_label || 'Low',
    report_count: Number(data.report_count ?? 1),
    representative_complaint_id: data.representative_complaint_id,
    created_at: data.created_at,
    updated_at: data.updated_at,
    admin_notes: data.admin_notes ?? '',
    status_updated_at: data.status_updated_at || data.created_at,
  };

  const sb = getSupabase();
  if (sb) {
    const { error } = await sb.from('main_issues').insert(payload);
    if (error) throw new Error('Failed to create main issue', { cause: error });
    return data.issue_id;
  }

  memMainIssues.push({
    id: issueSeq++,
    ...payload,
  });
  return data.issue_id;
}

export async function linkComplaintToIssue(
  issueId: string,
  complaintId: string,
  relationType = 'Primary',
  complaintFields?: Partial<ComplaintRecord>
) {
  const sb = getSupabase();
  if (sb) {
    const { data: existing } = await sb
      .from('issue_complaint_links')
      .select('id')
      .eq('issue_id', issueId)
      .eq('complaint_id', complaintId)
      .limit(1);

    if (!existing || existing.length === 0) {
      const { error } = await sb.from('issue_complaint_links').insert({
        issue_id: issueId,
        complaint_id: complaintId,
        relation_type: relationType,
        linked_at: nowIso(),
      });
      if (error) throw new Error('Failed to link complaint to issue', { cause: error });
    }

    const updateData: Record<string, unknown> = {
      issue_id: issueId,
      main_issue_id: issueId,
      ...(complaintFields || {}),
    };
    const { error: updErr } = await sb
      .from('complaints')
      .update(updateData)
      .eq('complaint_id', complaintId);
    if (updErr) throw new Error('Failed to update complaint issue link', { cause: updErr });
    return;
  }

  const existing = memLinks.find((l) => l.issue_id === issueId && l.complaint_id === complaintId);
  if (!existing) {
    memLinks.push({
      id: linkSeq++,
      issue_id: issueId,
      complaint_id: complaintId,
      relation_type: relationType,
      linked_at: nowIso(),
    });
  }
  const c = memComplaints.find((x) => x.complaint_id === complaintId);
  if (c) {
    c.issue_id = issueId;
    c.main_issue_id = issueId;
    if (complaintFields) Object.assign(c, complaintFields);
  }
}

export async function getIssueById(issueId: string): Promise<MainIssueRecord | null> {
  const sb = getSupabase();
  if (sb) {
    const { data, error } = await sb
      .from('main_issues')
      .select('*')
      .eq('issue_id', issueId)
      .limit(1);
    if (error) throw new Error('Failed to fetch issue', { cause: error });
    return data?.[0] ? normalizeIssue(data[0]) : null;
  }
  const found = memMainIssues.find((i) => i.issue_id === issueId);
  return found ? { ...found } : null;
}

export async function getIssueForComplaint(complaintId: string): Promise<MainIssueRecord | null> {
  const sb = getSupabase();
  if (sb) {
    const { data: links } = await sb
      .from('issue_complaint_links')
      .select('issue_id,relation_type,id')
      .eq('complaint_id', complaintId);

    if (!links || links.length === 0) {
      const c = await getComplaintById(complaintId);
      if (c && c.issue_id) {
        const issue = await getIssueById(c.issue_id);
        if (issue) issue.relation_type = 'Primary';
        return issue;
      }
      return null;
    }

    const sorted = [...links].sort((a, b) => {
      const ap = a.relation_type === 'Primary' ? 0 : 1;
      const bp = b.relation_type === 'Primary' ? 0 : 1;
      return ap - bp || (a.id ?? 0) - (b.id ?? 0);
    });
    const issue = await getIssueById(sorted[0].issue_id);
    if (issue) issue.relation_type = sorted[0].relation_type;
    return issue;
  }

  const links = memLinks
    .filter((l) => l.complaint_id === complaintId)
    .sort((a, b) => {
      const ap = a.relation_type === 'Primary' ? 0 : 1;
      const bp = b.relation_type === 'Primary' ? 0 : 1;
      return ap - bp || a.id - b.id;
    });

  if (links.length === 0) {
    const c = await getComplaintById(complaintId);
    if (c && c.issue_id) {
      const issue = await getIssueById(c.issue_id);
      if (issue) issue.relation_type = 'Primary';
      return issue;
    }
    return null;
  }
  const issue = await getIssueById(links[0].issue_id);
  if (issue) issue.relation_type = links[0].relation_type;
  return issue;
}

export async function getOpenIssuesForMatching(): Promise<MainIssueRecord[]> {
  const sb = getSupabase();
  let issues: MainIssueRecord[] = [];
  const repMap = new Map<string, string>();

  if (sb) {
    const { data, error } = await sb
      .from('main_issues')
      .select('*')
      .neq('status', 'Merged')
      .order('id', { ascending: false });
    if (error) throw new Error('Failed to load open issues', { cause: error });
    issues = (data || []).map((r) => normalizeIssue(r));

    const repIds = issues
      .map((i) => i.representative_complaint_id)
      .filter((x): x is string => Boolean(x));
    for (let i = 0; i < repIds.length; i += 100) {
      const chunk = repIds.slice(i, i + 100);
      const { data: cRows } = await sb
        .from('complaints')
        .select('complaint_id,description')
        .in('complaint_id', chunk);
      for (const c of cRows || []) {
        repMap.set(c.complaint_id, c.description || '');
      }
    }
  } else {
    issues = memMainIssues
      .filter((i) => i.status !== 'Merged')
      .sort((a, b) => b.id - a.id)
      .map((i) => ({ ...i }));
    for (const c of memComplaints) {
      repMap.set(c.complaint_id, c.description);
    }
  }

  for (const issue of issues) {
    const rid = issue.representative_complaint_id;
    issue.representative_description = (rid && repMap.get(rid)) || issue.description || '';
  }
  return issues;
}

export async function getComplaintsForIssue(issueId: string): Promise<ComplaintRecord[]> {
  const sb = getSupabase();
  if (sb) {
    const { data: links } = await sb
      .from('issue_complaint_links')
      .select('*')
      .eq('issue_id', issueId)
      .order('id', { ascending: true });

    const out: ComplaintRecord[] = [];
    for (const link of links || []) {
      const c = await getComplaintById(link.complaint_id);
      if (c) {
        c.relation_type = link.relation_type;
        c.linked_at = link.linked_at;
        out.push(c);
      }
    }
    return out;
  }

  const links = memLinks.filter((l) => l.issue_id === issueId).sort((a, b) => a.id - b.id);
  const out: ComplaintRecord[] = [];
  for (const link of links) {
    const c = await getComplaintById(link.complaint_id);
    if (c) {
      c.relation_type = link.relation_type;
      c.linked_at = link.linked_at;
      out.push(c);
    }
  }
  return out;
}

export async function countReportsForIssue(issueId: string): Promise<number> {
  const sb = getSupabase();
  if (sb) {
    const { count } = await sb
      .from('issue_complaint_links')
      .select('id', { count: 'exact', head: true })
      .eq('issue_id', issueId);
    return count ?? 0;
  }
  return memLinks.filter((l) => l.issue_id === issueId).length;
}

export async function updateIssue(issueId: string, fields: Partial<MainIssueRecord>) {
  const sb = getSupabase();
  if (sb) {
    const { error } = await sb
      .from('main_issues')
      .update({ ...fields, updated_at: nowIso() })
      .eq('issue_id', issueId);
    if (error) throw new Error('Failed to update issue', { cause: error });

    const syncKeys = (['severity', 'safety_impact', 'priority_score', 'priority'] as const).filter(
      (k) => k in fields
    );
    if (syncKeys.length > 0) {
      const { data: links } = await sb
        .from('issue_complaint_links')
        .select('complaint_id')
        .eq('issue_id', issueId);
      const ids = (links || []).map((l) => l.complaint_id);
      if (ids.length > 0) {
        const complaintPayload: Record<string, unknown> = { main_issue_id: issueId };
        for (const k of syncKeys) {
          complaintPayload[k] = (fields as Record<string, unknown>)[k];
        }
        for (let i = 0; i < ids.length; i += 100) {
          await sb.from('complaints').update(complaintPayload).in('complaint_id', ids.slice(i, i + 100));
        }
      }
    }
    return;
  }

  const issue = memMainIssues.find((i) => i.issue_id === issueId);
  if (!issue) return;
  Object.assign(issue, fields, { updated_at: nowIso() });
  const linkedIds = new Set(memLinks.filter((l) => l.issue_id === issueId).map((l) => l.complaint_id));
  for (const c of memComplaints) {
    if (linkedIds.has(c.complaint_id)) {
      if (fields.severity !== undefined) c.severity = fields.severity;
      if (fields.safety_impact !== undefined) c.safety_impact = fields.safety_impact;
      if (fields.priority_score !== undefined) c.priority_score = fields.priority_score;
      c.main_issue_id = issueId;
    }
  }
}

export async function updateIssuePriority(
  issueId: string,
  priorityScore: number,
  priorityLabel: string,
  reportCount?: number
) {
  const payload: Record<string, unknown> = {
    priority_score: priorityScore,
    priority_label: priorityLabel,
    updated_at: nowIso(),
  };
  if (reportCount !== undefined) payload.report_count = reportCount;

  const sb = getSupabase();
  if (sb) {
    const { error } = await sb.from('main_issues').update(payload).eq('issue_id', issueId);
    if (error) throw new Error('Failed to update issue priority', { cause: error });
    return;
  }

  const issue = memMainIssues.find((i) => i.issue_id === issueId);
  if (!issue) return;
  issue.priority_score = priorityScore;
  issue.priority_label = priorityLabel;
  issue.updated_at = nowIso();
  if (reportCount !== undefined) issue.report_count = reportCount;
}

export async function syncComplaintPriorityForIssue(issueId: string, priorityLabel: string) {
  const issue = await getIssueById(issueId);
  if (!issue) return;

  const sb = getSupabase();
  if (sb) {
    const { data: links } = await sb
      .from('issue_complaint_links')
      .select('complaint_id')
      .eq('issue_id', issueId);
    const ids = (links || []).map((l) => l.complaint_id);
    const complaintPayload = {
      main_issue_id: issueId,
      severity: issue.severity,
      safety_impact: issue.safety_impact,
      priority_score: issue.priority_score,
      priority: priorityLabel,
    };
    for (let i = 0; i < ids.length; i += 100) {
      await sb.from('complaints').update(complaintPayload).in('complaint_id', ids.slice(i, i + 100));
    }
    return;
  }

  const linkedIds = new Set(memLinks.filter((l) => l.issue_id === issueId).map((l) => l.complaint_id));
  for (const c of memComplaints) {
    if (linkedIds.has(c.complaint_id)) {
      c.main_issue_id = issueId;
      c.severity = issue.severity;
      c.safety_impact = issue.safety_impact;
      c.priority_score = issue.priority_score;
      c.priority = priorityLabel;
    }
  }
}

export async function logStatusUpdate(params: {
  issue_id: string;
  new_status: string;
  old_status?: string | null;
  updated_by?: string;
  note?: string | null;
  complaint_id?: string | null;
}) {
  const payload = {
    issue_id: params.issue_id,
    complaint_id: params.complaint_id ?? null,
    old_status: params.old_status ?? null,
    new_status: params.new_status,
    note: params.note ?? null,
    updated_by: params.updated_by || 'admin',
    updated_at: nowIso(),
  };

  const sb = getSupabase();
  if (sb) {
    await sb.from('issue_updates').insert(payload);
    return;
  }
  memUpdates.push({ id: updateSeq++, ...payload });
}

export async function getLatestStatusUpdateForIssue(issueId: string): Promise<IssueUpdateRecord | null> {
  const sb = getSupabase();
  if (sb) {
    const { data } = await sb
      .from('issue_updates')
      .select('*')
      .eq('issue_id', issueId)
      .order('id', { ascending: false })
      .limit(1);
    return (data?.[0] as IssueUpdateRecord) ?? null;
  }
  const list = memUpdates.filter((u) => u.issue_id === issueId).sort((a, b) => b.id - a.id);
  return list[0] ? { ...list[0] } : null;
}

export async function updateIssueStatus(
  issueId: string,
  newStatus: string,
  updatedBy = 'admin',
  note?: string
): Promise<boolean> {
  const issue = await getIssueById(issueId);
  if (!issue) return false;
  const oldStatus = issue.status;
  const now = nowIso();

  const sb = getSupabase();
  if (sb) {
    const { error } = await sb
      .from('main_issues')
      .update({ status: newStatus, status_updated_at: now, updated_at: now })
      .eq('issue_id', issueId);
    if (error) throw new Error('Failed to update issue status', { cause: error });

    const { data: links } = await sb
      .from('issue_complaint_links')
      .select('complaint_id')
      .eq('issue_id', issueId);
    const ids = (links || []).map((l) => l.complaint_id);
    for (let i = 0; i < ids.length; i += 100) {
      await sb
        .from('complaints')
        .update({
          status: newStatus,
          status_updated_at: now,
          latest_update_note: note || `Status updated to ${newStatus}`,
        })
        .in('complaint_id', ids.slice(i, i + 100));
    }

    await logStatusUpdate({
      issue_id: issueId,
      new_status: newStatus,
      old_status: oldStatus,
      updated_by: updatedBy,
      note: note ?? null,
    });
    return true;
  }

  const memIssue = memMainIssues.find((i) => i.issue_id === issueId);
  if (memIssue) {
    memIssue.status = newStatus;
    memIssue.status_updated_at = now;
    memIssue.updated_at = now;
  }
  const linkedIds = new Set(memLinks.filter((l) => l.issue_id === issueId).map((l) => l.complaint_id));
  for (const c of memComplaints) {
    if (linkedIds.has(c.complaint_id)) {
      c.status = newStatus;
      c.status_updated_at = now;
      c.latest_update_note = note || `Status updated to ${newStatus}`;
    }
  }
  await logStatusUpdate({
    issue_id: issueId,
    new_status: newStatus,
    old_status: oldStatus,
    updated_by: updatedBy,
    note: note ?? null,
  });
  return true;
}

// =========================
// DUPLICATE MATCHES
// =========================

export async function saveDuplicateSuggestion(data: {
  source_complaint_id: string;
  source_issue_id: string;
  target_issue_id: string;
  category_score: number;
  location_score: number;
  description_score: number;
  distance_meters: number | null;
  combined_score: number;
  classification: string;
  created_at: string;
}): Promise<number> {
  const sb = getSupabase();
  if (sb) {
    const { data: existing } = await sb
      .from('duplicate_matches')
      .select('id')
      .eq('source_complaint_id', data.source_complaint_id)
      .eq('target_issue_id', data.target_issue_id)
      .eq('status', 'Pending')
      .limit(1);
    if (existing && existing.length > 0) return existing[0].id;

    const { data: inserted, error } = await sb
      .from('duplicate_matches')
      .insert({
        source_complaint_id: data.source_complaint_id,
        source_issue_id: data.source_issue_id,
        target_issue_id: data.target_issue_id,
        category_score: data.category_score,
        location_score: data.location_score,
        description_score: data.description_score,
        distance_meters: data.distance_meters ?? null,
        combined_score: data.combined_score,
        classification: data.classification,
        status: 'Pending',
        created_at: data.created_at,
      })
      .select('id')
      .limit(1);
    if (error) throw new Error('Failed to save duplicate suggestion', { cause: error });
    return inserted?.[0]?.id ?? 0;
  }

  const existing = memDuplicates.find(
    (d) =>
      d.source_complaint_id === data.source_complaint_id &&
      d.target_issue_id === data.target_issue_id &&
      d.status === 'Pending'
  );
  if (existing) return existing.id;

  const id = dupSeq++;
  memDuplicates.push({
    id,
    ...data,
    distance_meters: data.distance_meters ?? null,
    status: 'Pending',
  });
  return id;
}

async function decorateSuggestions(rows: DuplicateMatchRecord[]): Promise<DuplicateMatchRecord[]> {
  const sb = getSupabase();
  const out: DuplicateMatchRecord[] = [];
  for (const r of rows) {
    const src = await getComplaintById(r.source_complaint_id);
    const tgt = await getIssueById(r.target_issue_id);
    let ids: string[] = [];
    if (sb) {
      const { data: links } = await sb
        .from('issue_complaint_links')
        .select('complaint_id')
        .eq('issue_id', r.target_issue_id);
      ids = (links || []).map((l) => l.complaint_id);
    } else {
      ids = memLinks.filter((l) => l.issue_id === r.target_issue_id).map((l) => l.complaint_id);
    }
    out.push({
      ...r,
      category_score: Number(r.category_score ?? 0),
      location_score: Number(r.location_score ?? 0),
      description_score: Number(r.description_score ?? 0),
      combined_score: Number(r.combined_score ?? 0),
      distance_meters: toFloat(r.distance_meters),
      source_category: src?.category,
      source_description: src?.description,
      source_location: src?.location_name,
      target_title: tgt?.title,
      target_category: tgt?.category,
      target_location: tgt?.location_name,
      target_report_count: tgt?.report_count ?? 0,
      related_complaint_ids: ids.join(', '),
      related_complaint_ids_list: ids,
    });
  }

  out.sort((a, b) => {
    const ap = a.status === 'Pending' ? 0 : 1;
    const bp = b.status === 'Pending' ? 0 : 1;
    if (ap !== bp) return ap - bp;
    if (b.combined_score !== a.combined_score) return b.combined_score - a.combined_score;
    return b.id - a.id;
  });
  return out;
}

export async function getDuplicateSuggestions(status?: string): Promise<DuplicateMatchRecord[]> {
  const sb = getSupabase();
  let rows: DuplicateMatchRecord[] = [];
  if (sb) {
    let q = sb.from('duplicate_matches').select('*');
    if (status) q = q.eq('status', status);
    const { data, error } = await q.order('id', { ascending: false });
    if (error) throw new Error('Failed to fetch duplicate suggestions', { cause: error });
    rows = (data || []) as DuplicateMatchRecord[];
  } else {
    rows = (status ? memDuplicates.filter((d) => d.status === status) : [...memDuplicates]).sort(
      (a, b) => b.id - a.id
    );
  }
  return decorateSuggestions(rows);
}

export async function getSuggestionsForComplaint(complaintId: string): Promise<DuplicateMatchRecord[]> {
  const sb = getSupabase();
  let rows: DuplicateMatchRecord[] = [];
  if (sb) {
    const { data } = await sb
      .from('duplicate_matches')
      .select('*')
      .eq('source_complaint_id', complaintId)
      .order('combined_score', { ascending: false })
      .order('id', { ascending: false });
    rows = (data || []) as DuplicateMatchRecord[];
  } else {
    rows = memDuplicates
      .filter((d) => d.source_complaint_id === complaintId)
      .sort((a, b) => b.combined_score - a.combined_score || b.id - a.id);
  }

  const out: DuplicateMatchRecord[] = [];
  for (const r of rows) {
    const tgt = await getIssueById(r.target_issue_id);
    out.push({
      ...r,
      combined_score: Number(r.combined_score ?? 0),
      description_score: Number(r.description_score ?? 0),
      distance_meters: toFloat(r.distance_meters),
      target_location: tgt?.location_name,
      target_title: tgt?.title,
    });
  }
  return out;
}

export async function getDuplicateSuggestionById(suggestionId: number): Promise<DuplicateMatchRecord | null> {
  const sb = getSupabase();
  if (sb) {
    const { data } = await sb
      .from('duplicate_matches')
      .select('*')
      .eq('id', suggestionId)
      .limit(1);
    return (data?.[0] as DuplicateMatchRecord) ?? null;
  }
  const found = memDuplicates.find((d) => d.id === suggestionId);
  return found ? { ...found } : null;
}

export async function setDuplicateSuggestionStatus(suggestionId: number, status: string) {
  const sb = getSupabase();
  if (sb) {
    const { error } = await sb
      .from('duplicate_matches')
      .update({ status, reviewed_at: nowIso() })
      .eq('id', suggestionId);
    if (error) throw new Error('Failed to update duplicate suggestion status', { cause: error });
    return;
  }
  const found = memDuplicates.find((d) => d.id === suggestionId);
  if (found) {
    found.status = status;
    found.reviewed_at = nowIso();
  }
}

export async function markIssueMerged(sourceIssueId: string, targetIssueId: string) {
  const now = nowIso();
  const sb = getSupabase();
  if (sb) {
    await sb
      .from('main_issues')
      .update({
        status: 'Merged',
        title: `Merged into ${targetIssueId}`,
        updated_at: now,
        status_updated_at: now,
      })
      .eq('issue_id', sourceIssueId);
    return;
  }
  const issue = memMainIssues.find((i) => i.issue_id === sourceIssueId);
  if (issue) {
    issue.status = 'Merged';
    issue.title = `Merged into ${targetIssueId}`;
    issue.updated_at = now;
    issue.status_updated_at = now;
  }
}

export async function transferIssueComplaints(sourceIssueId: string, targetIssueId: string) {
  const targetIssue = await getIssueById(targetIssueId);
  const complaintStatusUpdate: Record<string, unknown> = {
    issue_id: targetIssueId,
    main_issue_id: targetIssueId,
  };
  if (targetIssue && targetIssue.status !== 'Merged') {
    complaintStatusUpdate.status = targetIssue.status;
    complaintStatusUpdate.status_updated_at = nowIso();
  }

  const sb = getSupabase();
  if (sb) {
    const { data: links } = await sb
      .from('issue_complaint_links')
      .select('complaint_id,relation_type')
      .eq('issue_id', sourceIssueId);

    for (const link of links || []) {
      const { data: existing } = await sb
        .from('issue_complaint_links')
        .select('id')
        .eq('issue_id', targetIssueId)
        .eq('complaint_id', link.complaint_id)
        .limit(1);
      if (!existing || existing.length === 0) {
        await sb.from('issue_complaint_links').insert({
          issue_id: targetIssueId,
          complaint_id: link.complaint_id,
          relation_type: 'Confirmed Duplicate',
          linked_at: nowIso(),
        });
      }
      await sb
        .from('complaints')
        .update(complaintStatusUpdate)
        .eq('complaint_id', link.complaint_id);
    }
    await sb.from('issue_complaint_links').delete().eq('issue_id', sourceIssueId);
    return;
  }

  const links = memLinks.filter((l) => l.issue_id === sourceIssueId);
  for (const link of links) {
    const existing = memLinks.find(
      (l) => l.issue_id === targetIssueId && l.complaint_id === link.complaint_id
    );
    if (!existing) {
      memLinks.push({
        id: linkSeq++,
        issue_id: targetIssueId,
        complaint_id: link.complaint_id,
        relation_type: 'Confirmed Duplicate',
        linked_at: nowIso(),
      });
    }
    const c = memComplaints.find((x) => x.complaint_id === link.complaint_id);
    if (c) {
      c.issue_id = targetIssueId;
      c.main_issue_id = targetIssueId;
      if (targetIssue && targetIssue.status !== 'Merged') {
        c.status = targetIssue.status;
        c.status_updated_at = nowIso();
      }
    }
  }
  for (let i = memLinks.length - 1; i >= 0; i--) {
    if (memLinks[i].issue_id === sourceIssueId) memLinks.splice(i, 1);
  }
}

export async function getIssueWithDetails(issueId: string): Promise<IssueWithDetails | null> {
  const issue = await getIssueById(issueId);
  if (!issue) return null;

  const linkedComplaints = await getComplaintsForIssue(issueId);
  const sb = getSupabase();
  let sugRows: DuplicateMatchRecord[] = [];
  if (sb) {
    const { data } = await sb
      .from('duplicate_matches')
      .select('*')
      .eq('target_issue_id', issueId)
      .order('id', { ascending: false });
    sugRows = (data || []) as DuplicateMatchRecord[];
  } else {
    sugRows = memDuplicates.filter((d) => d.target_issue_id === issueId).sort((a, b) => b.id - a.id);
  }

  const decorated: DuplicateMatchRecord[] = [];
  for (const s of sugRows) {
    const src = await getComplaintById(s.source_complaint_id);
    decorated.push({
      ...s,
      category_score: Number(s.category_score ?? 0),
      location_score: Number(s.location_score ?? 0),
      description_score: Number(s.description_score ?? 0),
      combined_score: Number(s.combined_score ?? 0),
      distance_meters: toFloat(s.distance_meters),
      source_description: src?.description,
      source_location: src?.location_name,
    });
  }
  decorated.sort((a, b) => {
    const ap = a.status === 'Pending' ? 0 : 1;
    const bp = b.status === 'Pending' ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return b.combined_score - a.combined_score;
  });

  const photos: Array<{ complaint_id: string; filename: string; url: string; path: string }> = [];
  for (const c of linkedComplaints) {
    for (const img of await getImagesForComplaint(c.complaint_id)) {
      photos.push({
        complaint_id: c.complaint_id,
        filename: img.filename,
        url: img.url,
        path: img.path,
      });
    }
  }

  return {
    ...issue,
    complaints: linkedComplaints,
    report_count_actual: linkedComplaints.length,
    suggestions: decorated,
    latest_update: await getLatestStatusUpdateForIssue(issueId),
    photos,
  };
}

export async function getAllIssuesWithCounts(): Promise<MainIssueRecord[]> {
  const sb = getSupabase();
  let issues: MainIssueRecord[] = [];
  const counts = new Map<string, number>();

  if (sb) {
    const { data: issueRows } = await sb
      .from('main_issues')
      .select('*')
      .order('priority_score', { ascending: false })
      .order('id', { ascending: false });
    issues = (issueRows || []).map((r) => normalizeIssue(r));

    const { data: links } = await sb.from('issue_complaint_links').select('issue_id');
    for (const l of links || []) {
      counts.set(l.issue_id, (counts.get(l.issue_id) ?? 0) + 1);
    }
  } else {
    issues = memMainIssues.map((i) => ({ ...i }));
    for (const l of memLinks) {
      counts.set(l.issue_id, (counts.get(l.issue_id) ?? 0) + 1);
    }
  }

  for (const issue of issues) {
    issue.linked_reports = counts.get(issue.issue_id) ?? 0;
  }

  issues.sort((a, b) => {
    const am = a.status === 'Merged' ? 1 : 0;
    const bm = b.status === 'Merged' ? 1 : 0;
    if (am !== bm) return am - bm;
    if (b.priority_score !== a.priority_score) return b.priority_score - a.priority_score;
    return b.id - a.id;
  });
  return issues;
}

// =========================
// ADMIN / DASHBOARD
// =========================

export async function getDashboardStats() {
  const sb = getSupabase();
  if (sb) {
    const [totalC, totalI, pendC, inProg, resI, critI, dupR] = await Promise.all([
      sb.from('complaints').select('id', { count: 'exact', head: true }),
      sb.from('main_issues').select('id', { count: 'exact', head: true }).neq('status', 'Merged'),
      sb.from('complaints').select('id', { count: 'exact', head: true }).eq('status', 'Pending'),
      sb.from('main_issues').select('id', { count: 'exact', head: true }).eq('status', 'In Progress'),
      sb.from('main_issues').select('id', { count: 'exact', head: true }).eq('status', 'Resolved'),
      sb.from('main_issues').select('id', { count: 'exact', head: true }).eq('priority_label', 'Critical').neq('status', 'Merged'),
      sb.from('duplicate_matches').select('id', { count: 'exact', head: true }).eq('status', 'Pending'),
    ]);
    return {
      total_complaints: totalC.count ?? 0,
      total_issues: totalI.count ?? 0,
      pending_complaints: pendC.count ?? 0,
      in_progress: inProg.count ?? 0,
      resolved_issues: resI.count ?? 0,
      critical_issues: critI.count ?? 0,
      duplicate_reports: dupR.count ?? 0,
    };
  }

  return {
    total_complaints: memComplaints.length,
    total_issues: memMainIssues.filter((i) => i.status !== 'Merged').length,
    pending_complaints: memComplaints.filter((c) => c.status === 'Pending').length,
    in_progress: memMainIssues.filter((i) => i.status === 'In Progress').length,
    resolved_issues: memMainIssues.filter((i) => i.status === 'Resolved').length,
    critical_issues: memMainIssues.filter((i) => i.priority_label === 'Critical' && i.status !== 'Merged').length,
    duplicate_reports: memDuplicates.filter((d) => d.status === 'Pending').length,
  };
}

export async function getAllComplaintsAdmin(
  filters: {
    q?: string;
    category?: string;
    status?: string;
    priority?: string;
    location?: string;
  } = {},
  sortBy = 'created_at',
  sortDir = 'desc'
): Promise<ComplaintRecord[]> {
  const sb = getSupabase();
  let list: ComplaintRecord[] = [];
  const issueMap = new Map<string, { issue_id: string; priority_score: number; priority_label: string }>();

  if (sb) {
    const { data: cRows } = await sb
      .from('complaints')
      .select('*')
      .order('id', { ascending: false })
      .limit(1000);
    list = (cRows || []).map((r) => normalizeComplaint(r));

    const { data: iRows } = await sb
      .from('main_issues')
      .select('issue_id,priority_score,priority_label');
    for (const i of iRows || []) {
      issueMap.set(i.issue_id, {
        issue_id: i.issue_id,
        priority_score: Number(i.priority_score ?? 0),
        priority_label: i.priority_label,
      });
    }
  } else {
    list = [...memComplaints].sort((a, b) => b.id - a.id).slice(0, 1000).map((c) => ({ ...c }));
    for (const i of memMainIssues) {
      issueMap.set(i.issue_id, {
        issue_id: i.issue_id,
        priority_score: i.priority_score,
        priority_label: i.priority_label,
      });
    }
  }

  for (const c of list) {
    const issue = c.issue_id ? issueMap.get(c.issue_id) : undefined;
    const imgs = c.image_paths || [];
    c.issue_priority_score = issue?.priority_score ?? null;
    c.issue_priority_label = issue?.priority_label ?? null;
    c.first_image = imgs[0] || null;
    c.first_image_url = imgs[0] ? await getSignedImageUrl(imgs[0]) : null;
  }

  const q = (filters.q || '').trim().toLowerCase();
  if (q) {
    list = list.filter((c) =>
      [c.complaint_id, c.citizen_name, c.category, c.location_name, c.description]
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }
  if (filters.category) list = list.filter((c) => c.category === filters.category);
  if (filters.status) list = list.filter((c) => c.status === filters.status);
  if (filters.priority) {
    const p = filters.priority;
    list = list.filter((c) => c.issue_priority_label === p || c.priority === p);
  }
  if (filters.location) {
    const loc = filters.location.trim().toLowerCase();
    list = list.filter((c) => (c.location_name || '').toLowerCase().includes(loc));
  }

  const reverse = String(sortDir).toLowerCase() !== 'asc';
  list.sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'complaint_id':
        cmp = (a.complaint_id || '').localeCompare(b.complaint_id || '');
        break;
      case 'citizen_name':
        cmp = (a.citizen_name || '').toLowerCase().localeCompare((b.citizen_name || '').toLowerCase());
        break;
      case 'category':
        cmp = (a.category || '').localeCompare(b.category || '');
        break;
      case 'location_name':
        cmp = (a.location_name || '').toLowerCase().localeCompare((b.location_name || '').toLowerCase());
        break;
      case 'status':
        cmp = (a.status || '').localeCompare(b.status || '');
        break;
      case 'priority':
        cmp = Number(a.issue_priority_score ?? 0) - Number(b.issue_priority_score ?? 0);
        break;
      case 'created_at':
      default:
        cmp = (a.created_at || '').localeCompare(b.created_at || '');
        break;
    }
    return reverse ? -cmp : cmp;
  });

  return list;
}

export async function getFilterOptions() {
  const sb = getSupabase();
  let rows: Array<{ category?: string; location_name?: string }> = [];
  if (sb) {
    const { data } = await sb.from('complaints').select('category,location_name').limit(2000);
    rows = data || [];
  } else {
    rows = memComplaints;
  }
  const categories = Array.from(new Set(rows.map((r) => r.category).filter((x): x is string => Boolean(x)))).sort();
  const locations = Array.from(new Set(rows.map((r) => r.location_name).filter((x): x is string => Boolean(x)))).sort();
  return { categories, locations };
}

export async function getAnalyticsData() {
  const sb = getSupabase();
  let cRows: Array<{ category?: string; created_at?: string; status?: string }> = [];
  let iRows: Array<{ status?: string; priority_label?: string }> = [];
  let dRows: Array<{ status?: string }> = [];

  if (sb) {
    const [cR, iR, dR] = await Promise.all([
      sb.from('complaints').select('category,created_at,status').limit(5000),
      sb.from('main_issues').select('status,priority_label').neq('status', 'Merged').limit(5000),
      sb.from('duplicate_matches').select('status').limit(5000),
    ]);
    cRows = cR.data || [];
    iRows = iR.data || [];
    dRows = dR.data || [];
  } else {
    cRows = memComplaints;
    iRows = memMainIssues.filter((i) => i.status !== 'Merged');
    dRows = memDuplicates;
  }

  const catMap = new Map<string, number>();
  const dayMap = new Map<string, number>();
  for (const c of cRows) {
    const cat = c.category || 'Unknown';
    catMap.set(cat, (catMap.get(cat) ?? 0) + 1);
    const day = String(c.created_at || '').slice(0, 10);
    if (day) dayMap.set(day, (dayMap.get(day) ?? 0) + 1);
  }
  const by_category = Array.from(catMap.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([category, count]) => ({ category, count }));

  const statusMap = new Map<string, number>();
  const prMap = new Map<string, number>();
  for (const i of iRows) {
    const s = i.status || 'Unknown';
    statusMap.set(s, (statusMap.get(s) ?? 0) + 1);
    const p = i.priority_label || 'Unknown';
    prMap.set(p, (prMap.get(p) ?? 0) + 1);
  }

  const by_status = Array.from(statusMap.entries()).map(([status, count]) => ({ status, count }));
  const by_priority = Array.from(prMap.entries()).map(([priority_label, count]) => ({
    priority_label,
    count,
  }));
  const by_day = Array.from(dayMap.keys())
    .sort()
    .slice(-30)
    .map((day) => ({ day, count: dayMap.get(day)! }));

  const dupMap = new Map<string, number>();
  for (const d of dRows) {
    const s = d.status || 'Unknown';
    dupMap.set(s, (dupMap.get(s) ?? 0) + 1);
  }
  const duplicate_stats = Array.from(dupMap.entries()).map(([status, count]) => ({ status, count }));

  return { by_category, by_status, by_priority, by_day, duplicate_stats };
}

export async function getMapIssues() {
  const sb = getSupabase();
  let rows: Array<Record<string, unknown>> = [];
  if (sb) {
    const { data } = await sb
      .from('main_issues')
      .select('issue_id,category,location_name,latitude,longitude,status,priority_label,priority_score,report_count')
      .neq('status', 'Merged')
      .order('priority_score', { ascending: false });
    rows = data || [];
  } else {
    rows = memMainIssues
      .filter((i) => i.status !== 'Merged')
      .sort((a, b) => b.priority_score - a.priority_score) as unknown as Array<Record<string, unknown>>;
  }

  return rows.map((i) => ({
    issue_id: String(i.issue_id),
    category: String(i.category),
    location_name: String(i.location_name),
    latitude: toFloat(i.latitude),
    longitude: toFloat(i.longitude),
    status: String(i.status),
    priority_label: String(i.priority_label),
    priority_score: Number(i.priority_score ?? 0),
    report_count: Number(i.report_count ?? 1),
  }));
}

// =========================
// DEMO DATA (SAFE INSERT)
// =========================

export const DEMO_MARKER_COMPLAINT_ID = 'DEMO-CF-MARKER';

export async function demoDataExists(): Promise<boolean> {
  const sb = getSupabase();
  if (sb) {
    const { data } = await sb
      .from('complaints')
      .select('complaint_id')
      .eq('complaint_id', DEMO_MARKER_COMPLAINT_ID)
      .limit(1);
    return Boolean(data && data.length > 0);
  }
  return memComplaints.some((c) => c.complaint_id === DEMO_MARKER_COMPLAINT_ID);
}

export async function loadHackathonDemoData(demoImagePath = 'DEMO_PLACEHOLDER_SAMPLE_NOT_REAL_EVIDENCE.png') {
  if (await demoDataExists()) {
    return { inserted: false, reason: 'already_exists' };
  }

  const now = Date.now();
  const ts = (daysAgo = 0, minutes = 0) =>
    new Date(now - daysAgo * 86400000 - minutes * 60000).toISOString();

  const imagePaths = demoImagePath ? [demoImagePath] : [];

  await createComplaint({
    complaint_id: DEMO_MARKER_COMPLAINT_ID,
    citizen_name: 'Demo Marker (System)',
    mobile_number: '',
    category: 'Other',
    description: 'Marker row used to prevent duplicate insertion of the CivicFix AI hackathon demo dataset.',
    location_name: 'Demo / System',
    latitude: null,
    longitude: null,
    status: 'Pending',
    priority: 'Normal',
    created_at: ts(0, 1),
    issue_id: null,
    status_updated_at: ts(0, 1),
    latest_update_note: 'Demo dataset marker (not a real civic complaint).',
    image_paths: [],
  });

  const issueA = 'ISSUE-DEMO-001';
  const aCreated = ts(10, 30);
  const aComplaints: Array<[string, string, string, string, number, number, string]> = [
    ['DEMO-CF-001', 'Ravi Kumar', '9876500001', 'Large pothole near the bus stop causing traffic and risk to two-wheelers.', 17.91330, 77.53000, 'Primary'],
    ['DEMO-CF-002', 'Asha Patil', '9876500002', 'Deep pothole on Main Road by the bus stand. Bikes are skidding.', 17.91335, 77.53005, 'Confirmed Duplicate'],
    ['DEMO-CF-003', 'Imran Shaikh', '9876500003', 'Big road hole near bus stop on Main Road, needs urgent repair.', 17.91328, 77.53002, 'Confirmed Duplicate'],
    ['DEMO-CF-004', 'Meena Rao', '9876500004', 'Huge pothole close to the Main Road bus stand. Dangerous at night.', 17.91332, 77.53008, 'Confirmed Duplicate'],
    ['DEMO-CF-005', 'Suresh Naik', '9876500005', 'Road damaged with a deep pothole near the bus stop (Main Road).', 17.91331, 77.52996, 'Confirmed Duplicate'],
  ];

  for (let idx = 0; idx < aComplaints.length; idx++) {
    const [cid, name, mob, desc, lat, lon] = aComplaints[idx];
    await createComplaint({
      complaint_id: cid,
      citizen_name: name,
      mobile_number: mob,
      category: 'Pothole',
      description: `${desc} [DEMO SAMPLE - not real civic evidence]`,
      location_name: 'Main Road, Bidar',
      latitude: lat,
      longitude: lon,
      status: 'Pending',
      priority: 'Critical',
      created_at: ts(10, 25 - idx),
      status_updated_at: ts(10, 25 - idx),
      latest_update_note: 'Demo complaint submitted (sample data for hackathon demo).',
      image_paths: [...imagePaths],
    });
  }

  await createIssue({
    issue_id: issueA,
    category: 'Pothole',
    title: 'Pothole issue at Main Road, Bidar',
    description: 'Large pothole near the bus stop causing traffic and safety risk. [DEMO SAMPLE]',
    location_name: 'Main Road, Bidar',
    latitude: 17.91331,
    longitude: 77.53002,
    status: 'Pending',
    severity: 'Critical',
    safety_impact: 'Critical',
    priority_score: 0,
    priority_label: 'Critical',
    report_count: 5,
    representative_complaint_id: 'DEMO-CF-001',
    created_at: aCreated,
    updated_at: ts(0, 5),
    admin_notes: 'Demo dataset: multiple citizen reports for same pothole. Review duplicates to show AI grouping.',
    status_updated_at: aCreated,
  });

  for (const [cid, , , , , , rel] of aComplaints) {
    await linkComplaintToIssue(issueA, cid, rel, {
      severity: 'Critical',
      safety_impact: 'Critical',
    });
  }

  const confirmedDemoMatches: Array<[string, number, number, number, number, number, string]> = [
    ['DEMO-CF-002', 100, 99.2, 78.5, 12.0, 90.4, 'Strong Potential Duplicate'],
    ['DEMO-CF-003', 100, 99.4, 74.1, 9.0, 88.9, 'Strong Potential Duplicate'],
    ['DEMO-CF-004', 100, 98.8, 76.0, 15.0, 89.0, 'Strong Potential Duplicate'],
    ['DEMO-CF-005', 100, 99.6, 72.3, 8.0, 88.2, 'Strong Potential Duplicate'],
  ];
  const sb = getSupabase();
  for (const [src, catS, locS, descS, dist, comb, cls] of confirmedDemoMatches) {
    const payload = {
      source_complaint_id: src,
      source_issue_id: issueA,
      target_issue_id: issueA,
      category_score: catS,
      location_score: locS,
      description_score: descS,
      distance_meters: dist,
      combined_score: comb,
      classification: cls,
      status: 'Confirmed',
      created_at: ts(9, 10),
      reviewed_at: ts(9, 5),
    };
    if (sb) {
      await sb.from('duplicate_matches').insert(payload);
    } else {
      memDuplicates.push({ id: dupSeq++, ...payload });
    }
  }

  const issueB = 'ISSUE-DEMO-002';
  const bCreated = ts(3, 40);
  const bComplaints: Array<[string, string, string, string, number, number, string]> = [
    ['DEMO-CF-006', 'Priya Singh', '9876500006', 'Garbage accumulation near public area causing bad smell.', 17.91510, 77.52850, 'Primary'],
    ['DEMO-CF-007', 'Kiran Das', '9876500007', 'Pile of garbage not cleared near public area on College Road.', 17.91515, 77.52855, 'Confirmed Duplicate'],
  ];
  for (let idx = 0; idx < bComplaints.length; idx++) {
    const [cid, name, mob, desc, lat, lon] = bComplaints[idx];
    await createComplaint({
      complaint_id: cid,
      citizen_name: name,
      mobile_number: mob,
      category: 'Garbage',
      description: `${desc} [DEMO SAMPLE - not real civic evidence]`,
      location_name: 'College Road, Bidar',
      latitude: lat,
      longitude: lon,
      status: 'Pending',
      priority: 'Medium',
      created_at: ts(3, 30 - idx),
      status_updated_at: ts(3, 30 - idx),
      latest_update_note: 'Demo complaint submitted (sample data for hackathon demo).',
      image_paths: [...imagePaths],
    });
  }
  await createIssue({
    issue_id: issueB,
    category: 'Garbage',
    title: 'Garbage issue at College Road, Bidar',
    description: 'Garbage accumulation near public area. [DEMO SAMPLE]',
    location_name: 'College Road, Bidar',
    latitude: 17.91512,
    longitude: 77.52852,
    status: 'Pending',
    severity: 'Medium',
    safety_impact: 'Medium',
    priority_score: 0,
    priority_label: 'Medium',
    report_count: 2,
    representative_complaint_id: 'DEMO-CF-006',
    created_at: bCreated,
    updated_at: ts(0, 6),
    admin_notes: 'Demo dataset: garbage accumulation sample issue.',
    status_updated_at: bCreated,
  });
  for (const [cid, , , , , , rel] of bComplaints) {
    await linkComplaintToIssue(issueB, cid, rel);
  }

  const issueC = 'ISSUE-DEMO-003';
  const cCreated = ts(5, 50);
  const cComplaints: Array<[string, string, string, string, number, number, string]> = [
    ['DEMO-CF-008', 'Arun Patil', '9876500008', 'Streetlight not working, area is dark and unsafe at night.', 17.91420, 77.53120, 'Primary'],
    ['DEMO-CF-009', 'Neha Kulkarni', '9876500009', 'Street light pole not functioning on Market Road.', 17.91425, 77.53118, 'Confirmed Duplicate'],
    ['DEMO-CF-010', 'Vijay More', '9876500010', 'No streetlight near Market Road junction, difficult to walk after sunset.', 17.91418, 77.53125, 'Confirmed Duplicate'],
  ];
  for (let idx = 0; idx < cComplaints.length; idx++) {
    const [cid, name, mob, desc, lat, lon] = cComplaints[idx];
    await createComplaint({
      complaint_id: cid,
      citizen_name: name,
      mobile_number: mob,
      category: 'Streetlight',
      description: `${desc} [DEMO SAMPLE - not real civic evidence]`,
      location_name: 'Market Road, Bidar',
      latitude: lat,
      longitude: lon,
      status: 'Pending',
      priority: 'High',
      created_at: ts(5, 40 - idx),
      status_updated_at: ts(5, 40 - idx),
      latest_update_note: 'Demo complaint submitted (sample data for hackathon demo).',
      image_paths: [...imagePaths],
    });
  }
  await createIssue({
    issue_id: issueC,
    category: 'Streetlight',
    title: 'Streetlight issue at Market Road, Bidar',
    description: 'Streetlight not working, causing safety concern at night. [DEMO SAMPLE]',
    location_name: 'Market Road, Bidar',
    latitude: 17.91421,
    longitude: 77.53121,
    status: 'Pending',
    severity: 'High',
    safety_impact: 'High',
    priority_score: 0,
    priority_label: 'High',
    report_count: 3,
    representative_complaint_id: 'DEMO-CF-008',
    created_at: cCreated,
    updated_at: ts(0, 7),
    admin_notes: 'Demo dataset: streetlight issue sample.',
    status_updated_at: cCreated,
  });
  for (const [cid, , , , , , rel] of cComplaints) {
    await linkComplaintToIssue(issueC, cid, rel);
  }

  const issueAPending = 'ISSUE-DEMO-004';
  const pendingCid = 'DEMO-CF-011';
  const pendingCreated = ts(1, 20);
  await createComplaint({
    complaint_id: pendingCid,
    citizen_name: 'Demo Citizen (Pending Match)',
    mobile_number: '9876500011',
    category: 'Pothole',
    description: 'There is a dangerous pothole near the bus stop on Main Road, Bidar. Vehicles are getting damaged. [DEMO SAMPLE - not real civic evidence]',
    location_name: 'Main Road Bus Stop, Bidar',
    latitude: 17.91329,
    longitude: 77.53004,
    status: 'Pending',
    priority: 'High',
    created_at: pendingCreated,
    status_updated_at: pendingCreated,
    latest_update_note: 'Demo complaint submitted (sample data for duplicate-detection demo).',
    image_paths: [...imagePaths],
  });
  await createIssue({
    issue_id: issueAPending,
    category: 'Pothole',
    title: 'Pothole issue at Main Road Bus Stop, Bidar',
    description: 'Dangerous pothole near bus stop on Main Road. [DEMO SAMPLE - pending duplicate review]',
    location_name: 'Main Road Bus Stop, Bidar',
    latitude: 17.91329,
    longitude: 77.53004,
    status: 'Pending',
    severity: 'High',
    safety_impact: 'High',
    priority_score: 0,
    priority_label: 'High',
    report_count: 1,
    representative_complaint_id: pendingCid,
    created_at: pendingCreated,
    updated_at: ts(0, 8),
    admin_notes: 'Demo dataset: pending duplicate candidate. Confirm in Duplicate Detection to merge into ISSUE-DEMO-001.',
    status_updated_at: pendingCreated,
  });
  await linkComplaintToIssue(issueAPending, pendingCid, 'Primary');
  await saveDuplicateSuggestion({
    source_complaint_id: pendingCid,
    source_issue_id: issueAPending,
    target_issue_id: issueA,
    category_score: 100.0,
    location_score: 99.5,
    description_score: 82.0,
    distance_meters: 7.5,
    combined_score: 91.2,
    classification: 'Strong Potential Duplicate',
    created_at: ts(1, 15),
  });

  return {
    inserted: true,
    issues: [issueA, issueB, issueC, issueAPending],
    complaints: 11,
    marker: DEMO_MARKER_COMPLAINT_ID,
  };
}
