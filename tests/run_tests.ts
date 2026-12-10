import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  calculateDescriptionSimilarity,
  findDuplicateCandidates,
  haversineDistanceMeters,
} from '../src/aiEngine.js';
import { createApp, validateImageMagicBytes } from '../src/app.js';
import {
  calculatePriorityScore,
  getDefaultSafetyLabel,
} from '../src/priorityEngine.js';
import crypto from 'node:crypto';
import { resetLoginRateLimitsForTests } from '../src/session.js';
import {
  initDb,
  isSupabaseConfigured,
  resetMemoryStoreForTests,
  verifyPasswordHash,
} from '../src/store.js';
import { createMockSupabaseServer } from './mock_supabase.js';

// Minimal valid 1x1 PNG buffer
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

interface HttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  buffer: Buffer;
}

class TestClient {
  baseUrl: string;
  cookie = '';

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  private updateCookies(setCookieHeaders: string[] | string | undefined) {
    if (!setCookieHeaders) return;
    const arr = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    const map = new Map<string, string>();
    if (this.cookie) {
      for (const part of this.cookie.split(';')) {
        const idx = part.indexOf('=');
        if (idx > 0) map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
      }
    }
    for (const raw of arr) {
      const first = raw.split(';')[0];
      const idx = first.indexOf('=');
      if (idx <= 0) continue;
      const k = first.slice(0, idx).trim();
      const v = first.slice(idx + 1).trim();
      if (raw.includes('Max-Age=0')) {
        map.delete(k);
      } else {
        map.set(k, v);
      }
    }
    this.cookie = Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async request(
    method: string,
    urlPath: string,
    options: {
      body?: string | Buffer;
      headers?: Record<string, string>;
    } = {}
  ): Promise<HttpResponse> {
    const target = new URL(urlPath, this.baseUrl);
    const reqHeaders: Record<string, string> = {
      ...(options.headers || {}),
    };
    if (this.cookie) {
      reqHeaders.cookie = this.cookie;
    }

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method,
          headers: reqHeaders,
        },
        (res) => {
          this.updateCookies(res.headers['set-cookie']);
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on('end', () => {
            const buffer = Buffer.concat(chunks);
            resolve({
              status: res.statusCode || 0,
              headers: res.headers,
              body: buffer.toString('utf8'),
              buffer,
            });
          });
        }
      );
      req.on('error', reject);
      if (options.body) req.write(options.body);
      req.end();
    });
  }

  get(urlPath: string, headers?: Record<string, string>) {
    return this.request('GET', urlPath, { headers });
  }

  postForm(urlPath: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
    const encoded = new URLSearchParams(fields).toString();
    return this.request('POST', urlPath, {
      body: encoded,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': String(Buffer.byteLength(encoded)),
        ...headers,
      },
    });
  }
}

function extractCsrfToken(html: string): string {
  const m = html.match(/name="_csrf"\s+value="([^"]+)"/);
  return m ? m[1] : '';
}

function buildMultipartForm(
  fields: Record<string, string>,
  files: Array<{ field: string; filename: string; contentType: string; data: Buffer }> = []
): { body: Buffer; contentType: string } {
  const boundary = '----CivicFixTestBoundary' + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];

  for (const [k, v] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
        'utf8'
      )
    );
  }
  for (const f of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.filename}"\r\nContent-Type: ${f.contentType}\r\n\r\n`,
        'utf8'
      )
    );
    parts.push(f.data);
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));

  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

describe('CivicFix AI Unit Tests', () => {
  it('priorityEngine calculates weighted score and labels accurately', () => {
    const low = calculatePriorityScore({
      severity: 'Low',
      report_count: 1,
      created_at: new Date().toISOString(),
      status: 'Pending',
      category: 'Other',
      safety_impact: 'Low',
    });
    assert.ok(low.priority_score < 45);
    assert.equal(low.priority_label, 'Low');

    const critical = calculatePriorityScore({
      severity: 'Critical',
      report_count: 12,
      created_at: new Date(Date.now() - 10 * 86400000).toISOString(),
      status: 'Pending',
      category: 'Pothole',
      safety_impact: 'Critical',
    });
    assert.ok(critical.priority_score >= 80);
    assert.equal(critical.priority_label, 'Critical');
    assert.equal(getDefaultSafetyLabel('Water Leakage'), 'Medium');
    assert.equal(getDefaultSafetyLabel('Pothole'), 'High');

    const resolved = calculatePriorityScore({
      severity: 'High',
      report_count: 5,
      created_at: new Date(Date.now() - 20 * 86400000).toISOString(),
      status: 'Resolved',
      category: 'Pothole',
      safety_impact: 'High',
    });
    assert.equal(resolved.duration_score, 0);
  });

  it('aiEngine computes haversine distance, TF-IDF cosine similarity, and duplicate thresholds', () => {
    const close = haversineDistanceMeters(17.9133, 77.5300, 17.91335, 77.53005);
    assert.ok(close > 0 && close < 20);

    const simSame = calculateDescriptionSimilarity(
      'Deep pothole near bus stop on Main Road causing bike skids',
      'Large pothole near the bus stop on Main Road risking bikes'
    );
    assert.ok(simSame > 30);

    const matches = findDuplicateCandidates(
      {
        complaint_id: 'CF-NEW-1',
        category: 'Pothole',
        description: 'Large deep pothole near bus stop on Main Road Bidar',
        latitude: 17.91331,
        longitude: 77.53002,
      },
      [
        {
          issue_id: 'ISSUE-1',
          category: 'Pothole',
          representative_description: 'Deep pothole near bus stop on Main Road Bidar',
          latitude: 17.9133,
          longitude: 77.53,
        },
        {
          issue_id: 'ISSUE-FAR',
          category: 'Pothole',
          representative_description: 'Deep pothole near bus stop on Main Road Bidar',
          latitude: 17.9233, // > 1 km away
          longitude: 77.53,
        },
        {
          issue_id: 'ISSUE-CAT',
          category: 'Garbage',
          representative_description: 'Garbage pile near Main Road',
          latitude: 17.9133,
          longitude: 77.53,
        },
      ]
    );

    assert.equal(matches.length, 1);
    assert.equal(matches[0].target_issue_id, 'ISSUE-1');
    assert.equal(matches[0].classification, 'Strong Potential Duplicate');
  });

  it('validateImageMagicBytes enforces real PNG/JPEG/WEBP headers', () => {
    assert.equal(validateImageMagicBytes(VALID_PNG, 'png'), true);
    assert.equal(validateImageMagicBytes(Buffer.from('not a real png image'), 'png'), false);
    assert.equal(validateImageMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]), 'jpg'), true);
  });
});

describe('CivicFix AI End-to-End & Security Tests', () => {
  let server: http.Server;
  let baseUrl = '';
  const createdUploadFiles: string[] = [];

  before(async () => {
    // Force clean in-memory preview state for deterministic tests
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_KEY;
    delete process.env.ADMIN_PASSWORD;
    resetMemoryStoreForTests();
    resetLoginRateLimitsForTests();

    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    for (const file of createdUploadFiles) {
      const target = path.join(uploadsDir, file);
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    }
  });

  it('serves all public pages and sets baseline security headers', async () => {
    const client = new TestClient(baseUrl);
    for (const route of ['/', '/report', '/track', '/about']) {
      const res = await client.get(route);
      assert.equal(res.status, 200, `GET ${route} should return 200`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['x-powered-by'], undefined);
      assert.equal(res.headers['x-frame-options'], undefined);
    }
  });

  it('validates citizen report submission, rejects fake images, and stores real PNG uploads', async () => {
    const client = new TestClient(baseUrl);

    // Reject short description & invalid coordinates
    const badForm = buildMultipartForm({
      citizen_name: 'Alice',
      category: 'Pothole',
      description: 'short',
      location_name: 'MG Road',
      latitude: '999',
      longitude: '77.5',
    });
    const badRes = await client.request('POST', '/report', {
      body: badForm.body,
      headers: {
        'content-type': badForm.contentType,
        'content-length': String(badForm.body.length),
      },
    });
    assert.equal(badRes.status, 400);
    assert.match(badRes.body, /detailed description/i);
    assert.match(badRes.body, /Latitude must be a valid coordinate/i);

    // Reject disguised text payload with .png extension
    const fakeImgForm = buildMultipartForm(
      {
        citizen_name: 'Alice',
        category: 'Pothole',
        description: 'Large pothole near MG Road junction with bad water logging.',
        location_name: 'MG Road',
      },
      [
        {
          field: 'photos',
          filename: 'payload.png',
          contentType: 'image/png',
          data: Buffer.from('<script>alert(1)</script>'),
        },
      ]
    );
    const fakeImgRes = await client.request('POST', '/report', {
      body: fakeImgForm.body,
      headers: {
        'content-type': fakeImgForm.contentType,
        'content-length': String(fakeImgForm.body.length),
      },
    });
    assert.equal(fakeImgRes.status, 400);
    assert.match(fakeImgRes.body, /does not appear to be a valid image file/i);

    // Valid complaint + XSS payload string in location_name/description to verify escaping later
    const xssPayload = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
    const validForm = buildMultipartForm(
      {
        citizen_name: 'Alice Tester',
        mobile_number: '9876543210',
        category: 'Pothole',
        description: `Deep pothole near bus stop ${xssPayload}`,
        location_name: `MG Road ${xssPayload}`,
        latitude: '17.9133',
        longitude: '77.5300',
      },
      [
        {
          field: 'photos',
          filename: 'pothole.png',
          contentType: 'image/png',
          data: VALID_PNG,
        },
      ]
    );
    const okRes = await client.request('POST', '/report', {
      body: validForm.body,
      headers: {
        'content-type': validForm.contentType,
        'content-length': String(validForm.body.length),
      },
    });
    assert.equal(okRes.status, 302);
    const location = String(okRes.headers.location || '');
    assert.match(location, /^\/success\/CF-\d{4}-\d{4}$/);

    const complaintId = location.replace('/success/', '');
    const successRes = await client.get(location);
    assert.equal(successRes.status, 200);
    assert.ok(successRes.body.includes(complaintId));
    assert.ok(!successRes.body.includes('<script>alert("xss")</script>'), 'XSS must be escaped in HTML');

    // Track complaint via POST /track AND GET /track?id=... & verify uploaded PNG is retrievable
    const trackRes = await client.postForm('/track', { complaint_id: complaintId });
    assert.equal(trackRes.status, 200);
    assert.ok(trackRes.body.includes(complaintId));

    const trackGetRes = await client.get(`/track?id=${encodeURIComponent(complaintId)}`);
    assert.equal(trackGetRes.status, 200);
    assert.ok(trackGetRes.body.includes(complaintId));

    const notFoundTrack = await client.postForm('/track', { complaint_id: 'CF-9999-9999' });
    assert.equal(notFoundTrack.status, 200);
    assert.match(notFoundTrack.body, /Complaint not found/i);

    const imgMatch = trackRes.body.match(/\/uploads\/([^"']+)/);
    assert.ok(imgMatch, 'Uploaded photo link should appear on track page');
    const uploadedFile = decodeURIComponent(imgMatch[1]);
    createdUploadFiles.push(uploadedFile);

    const imgRes = await client.get(`/uploads/${encodeURIComponent(uploadedFile)}`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers['content-type'], 'image/png');

    // Submit a second similar citizen report nearby to trigger automatic AI duplicate detection
    const dupForm = buildMultipartForm({
      citizen_name: 'Bob Nearby',
      category: 'Pothole',
      description: 'Large deep pothole near bus stop on MG Road causing traffic risk.',
      location_name: 'MG Road Bus Stop',
      latitude: '17.91332',
      longitude: '77.53003',
    });
    const dupOk = await client.request('POST', '/report', {
      body: dupForm.body,
      headers: {
        'content-type': dupForm.contentType,
        'content-length': String(dupForm.body.length),
      },
    });
    assert.equal(dupOk.status, 302);
    const dupSuccess = await client.get(String(dupOk.headers.location || ''));
    assert.equal(dupSuccess.status, 200);
    assert.match(dupSuccess.body, /Potential Duplicate Detected/i);

    // Verify client JS no longer uses window.alert()
    const mainJs = await client.get('/static/js/main.js');
    assert.equal(mainJs.status, 200);
    assert.ok(!/\balert\s*\(/.test(mainJs.body), 'static/js/main.js must not call window.alert()');
  });

  it('blocks unauthenticated admin routes and sanitizes open redirects', async () => {
    const anon = new TestClient(baseUrl);
    for (const adminPath of [
      '/admin/complaints',
      '/admin/issues',
      '/admin/duplicates',
      '/admin/priority',
      '/admin/analytics',
    ]) {
      const res = await anon.get(adminPath);
      assert.equal(res.status, 302, `${adminPath} must redirect unauthenticated users`);
      assert.ok(String(res.headers.location || '').startsWith('/admin?next='));
    }

    // Open redirect guard on ?next=//evil.com
    const loginPage = await anon.get('/admin?next=//evil.example/phish');
    assert.equal(loginPage.status, 200);
    assert.ok(!loginPage.body.includes('evil.example'));
  });

  it('enforces first-run admin setup, CSRF/Origin checks, demo workflow, duplicate merge, XSS safety, and rate limits', async () => {
    const admin = new TestClient(baseUrl);

    // 1. First-run setup page
    const setupPage = await admin.get('/admin');
    assert.equal(setupPage.status, 200);
    assert.match(setupPage.body, /Initial Admin Setup/);
    const initialCookie = admin.cookie;
    const setupCsrf = extractCsrfToken(setupPage.body);
    assert.ok(setupCsrf.length >= 16);

    // Missing CSRF should fail 403
    const missingCsrfRes = await admin.postForm('/admin/setup', {
      username: 'admin',
      password: 'StrongPassword!123',
      confirm_password: 'StrongPassword!123',
    });
    assert.equal(missingCsrfRes.status, 403);

    // Mismatched Origin should fail 403 even with valid CSRF
    const badOriginRes = await admin.postForm(
      '/admin/setup',
      {
        _csrf: setupCsrf,
        username: 'admin',
        password: 'StrongPassword!123',
        confirm_password: 'StrongPassword!123',
      },
      { origin: 'https://attacker.example' }
    );
    assert.equal(badOriginRes.status, 403);

    // Weak password rejected 400
    const weakRes = await admin.postForm('/admin/setup', {
      _csrf: setupCsrf,
      username: 'admin',
      password: '123',
      confirm_password: '123',
    });
    assert.equal(weakRes.status, 400);

    // Valid setup succeeds & rotates session cookie
    const setupOk = await admin.postForm('/admin/setup', {
      _csrf: setupCsrf,
      username: 'civicadmin',
      password: 'StrongPassword!123',
      confirm_password: 'StrongPassword!123',
    });
    assert.equal(setupOk.status, 302);
    assert.equal(setupOk.headers.location, '/admin');
    assert.notEqual(admin.cookie, initialCookie, 'Session ID must rotate after setup');

    // Re-attempting /admin/setup must return 403 once claimed
    const dashAfterSetup = await admin.get('/admin');
    assert.equal(dashAfterSetup.status, 200);
    const adminCsrf = extractCsrfToken(dashAfterSetup.body);
    const reSetupRes = await admin.postForm('/admin/setup', {
      _csrf: adminCsrf,
      username: 'hacker',
      password: 'StrongPassword!123',
      confirm_password: 'StrongPassword!123',
    });
    assert.equal(reSetupRes.status, 403);

    // Verify XSS payload submitted earlier is NOT raw-injected into Leaflet popup JS or HTML
    assert.ok(!dashAfterSetup.body.includes('<script>alert("xss")</script>'));
    assert.ok(dashAfterSetup.body.includes('popupEl.appendChild'));

    // 2. Load hackathon demo data
    const demoRes = await admin.postForm('/admin/load-demo-data', { _csrf: adminCsrf });
    assert.equal(demoRes.status, 302);

    // Verify ISSUE-DEMO-001..004 exist and duplicates page has Pending suggestion
    const dupPage = await admin.get('/admin/duplicates');
    assert.equal(dupPage.status, 200);
    assert.match(dupPage.body, /DEMO-CF-011/);
    assert.match(dupPage.body, /ISSUE-DEMO-001/);

    const confirmMatch = dupPage.body.match(/action="(\/admin\/suggestion\/\d+\/confirm)"/);
    assert.ok(confirmMatch, 'Pending duplicate suggestion confirm form must be rendered');
    const dupCsrf = extractCsrfToken(dupPage.body);

    const mergeRes = await admin.postForm(confirmMatch[1], { _csrf: dupCsrf });
    assert.equal(mergeRes.status, 302);

    const issue1Page = await admin.get('/admin/issue/ISSUE-DEMO-001');
    assert.equal(issue1Page.status, 200);
    assert.match(issue1Page.body, /All Related Complaints \(6\)/);

    const issue4Page = await admin.get('/admin/issue/ISSUE-DEMO-004');
    assert.equal(issue4Page.status, 200);
    assert.match(issue4Page.body, /Merged/);

    // 3. Update issue priority/status & recalculate
    const issue2Page = await admin.get('/admin/issue/ISSUE-DEMO-002');
    const issue2Csrf = extractCsrfToken(issue2Page.body);
    const updRes = await admin.postForm('/admin/issue/ISSUE-DEMO-002/update', {
      _csrf: issue2Csrf,
      severity: 'Critical',
      safety_impact: 'High',
      status: 'In Progress',
      admin_notes: 'Team dispatched for clearance.',
    });
    assert.equal(updRes.status, 302);

    const issue2Updated = await admin.get('/admin/issue/ISSUE-DEMO-002');
    assert.match(issue2Updated.body, /In Progress/);
    assert.match(issue2Updated.body, /Team dispatched for clearance/);

    // 4. Verify analytics, priority, complaints filtering pages
    for (const p of [
      '/admin/complaints',
      '/admin/complaints?category=Pothole&sort_by=priority&sort_dir=desc',
      '/admin/complaints/DEMO-CF-001',
      '/admin/issues',
      '/admin/priority',
      '/admin/analytics',
    ]) {
      const r = await admin.get(p);
      assert.equal(r.status, 200, `GET ${p} should return 200`);
    }

    const analyticsRes = await admin.get('/admin/analytics');
    assert.ok(!analyticsRes.body.includes('<script>alert("xss")</script>'));
    assert.ok(analyticsRes.body.includes('popupEl.appendChild'));

    // 5. Path traversal protection on /uploads
    for (const badUpload of ['/uploads/..%2Fpackage.json', '/uploads/.env', '/uploads/.gitkeep']) {
      const r = await admin.get(badUpload);
      assert.equal(r.status, 404, `${badUpload} must return 404`);
    }

    // 6. Logout and test login + rate limiting
    await admin.get('/admin/logout');
    const loginView = await admin.get('/admin/login?next=/admin/issues');
    assert.equal(loginView.status, 200);
    assert.match(loginView.body, /Admin Login/);
    const loginCsrf = extractCsrfToken(loginView.body);

    // Trigger 10 failed attempts from a distinct forwarded IP
    for (let i = 0; i < 10; i++) {
      const failRes = await admin.postForm(
        '/admin/login',
        { _csrf: loginCsrf, username: 'civicadmin', password: 'wrong-password' },
        { 'x-forwarded-for': '203.0.113.55' }
      );
      assert.equal(failRes.status, 401);
    }
    const lockedRes = await admin.postForm(
      '/admin/login',
      { _csrf: loginCsrf, username: 'civicadmin', password: 'StrongPassword!123' },
      { 'x-forwarded-for': '203.0.113.55' }
    );
    assert.equal(lockedRes.status, 429);

    // Valid login from another IP works and redirects to next=/admin/issues
    const validLogin = await admin.postForm(
      '/admin/login?next=/admin/issues',
      { _csrf: loginCsrf, username: 'civicadmin', password: 'StrongPassword!123' },
      { 'x-forwarded-for': '203.0.113.99' }
    );
    assert.equal(validLogin.status, 302);
    assert.equal(validLogin.headers.location, '/admin/issues');
  });

  it('falls back cleanly to in-memory storage when Supabase URL is unreachable or placeholder', async () => {
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_KEY;
    try {
      process.env.SUPABASE_URL = '"https://your-project.supabase.co/"';
      process.env.SUPABASE_KEY = 'dummy-key';
      resetMemoryStoreForTests();
      assert.equal(isSupabaseConfigured(), false);

      process.env.SUPABASE_URL = 'http://127.0.0.1:1';
      process.env.SUPABASE_KEY = 'dummy-key';
      resetMemoryStoreForTests();
      const status = await initDb();
      assert.equal(status.backend, 'memory');
      assert.ok(status.warning);
      assert.equal(isSupabaseConfigured(), false);
    } finally {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_KEY;
      else process.env.SUPABASE_KEY = prevKey;
      resetMemoryStoreForTests();
    }
  });

  it('verifies legacy Werkzeug pbkdf2/scrypt hashes and node_scrypt hashes', () => {
    const salt = 'testsalt123';
    const pbkdfHex = crypto.pbkdf2Sync('MySecretPass', salt, 1000, 32, 'sha256').toString('hex');
    assert.equal(verifyPasswordHash('MySecretPass', `pbkdf2:sha256:1000$${salt}$${pbkdfHex}`), true);
    assert.equal(verifyPasswordHash('WrongPass', `pbkdf2:sha256:1000$${salt}$${pbkdfHex}`), false);

    const scryptHex = crypto
      .scryptSync('MySecretPass', salt, 64, { N: 16384, r: 8, p: 1 })
      .toString('hex');
    assert.equal(verifyPasswordHash('MySecretPass', `scrypt:16384:8:1$${salt}$${scryptHex}`), true);
  });

  it('runs full citizen + admin + storage workflow end-to-end against Supabase REST/Storage API', async () => {
    const mockSb = createMockSupabaseServer();
    let sbUrl = '';
    await new Promise<void>((resolve) => {
      mockSb.server.listen(0, '127.0.0.1', () => {
        const addr = mockSb.server.address();
        if (addr && typeof addr === 'object') {
          sbUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_KEY;
    let appServer: http.Server | undefined;

    try {
      process.env.SUPABASE_URL = sbUrl;
      process.env.SUPABASE_KEY = 'mock-service-role-key';
      resetMemoryStoreForTests();
      resetLoginRateLimitsForTests();

      const status = await initDb();
      assert.equal(status.backend, 'supabase');
      assert.equal(status.warning, undefined);
      assert.equal(isSupabaseConfigured(), true);
      assert.ok(mockSb.buckets.has('civicfix-images'), 'initDb must auto-create private bucket if missing');

      const app = createApp();
      let appBaseUrl = '';
      await new Promise<void>((resolve) => {
        appServer = app.listen(0, '127.0.0.1', () => {
          const addr = appServer!.address();
          if (addr && typeof addr === 'object') {
            appBaseUrl = `http://127.0.0.1:${addr.port}`;
          }
          resolve();
        });
      });

      const citizen = new TestClient(appBaseUrl);
      const admin = new TestClient(appBaseUrl);

      // 1. Admin setup & login on Supabase users table
      const setupGet = await admin.get('/admin');
      assert.equal(setupGet.status, 200);
      const setupCsrf = extractCsrfToken(setupGet.body);
      const setupPost = await admin.postForm('/admin/setup', {
        _csrf: setupCsrf,
        username: 'sbadmin',
        password: 'SupabasePassword!9',
        confirm_password: 'SupabasePassword!9',
      });
      assert.equal(setupPost.status, 302);
      assert.equal(mockSb.tables.users.length, 1);

      const dash = await admin.get('/admin');
      assert.equal(dash.status, 200);
      const dashCsrf = extractCsrfToken(dash.body);

      // 2. Citizen submits complaint with PNG uploaded to Supabase Storage
      const form = buildMultipartForm(
        {
          citizen_name: 'Supabase Citizen',
          mobile_number: '9988776655',
          category: 'Streetlight',
          description: 'Broken streetlight pole outside school gate making road dark.',
          location_name: 'School Gate Road',
          latitude: '17.9140',
          longitude: '77.5310',
        },
        [
          {
            field: 'photos',
            filename: 'lamp.png',
            contentType: 'image/png',
            data: VALID_PNG,
          },
        ]
      );
      const repRes = await citizen.request('POST', '/report', {
        body: form.body,
        headers: {
          'content-type': form.contentType,
          'content-length': String(form.body.length),
        },
      });
      assert.equal(repRes.status, 302);
      const complaintId = String(repRes.headers.location || '').replace('/success/', '');
      assert.equal(mockSb.tables.complaints.length, 1);
      assert.equal(mockSb.tables.main_issues.length, 1);
      assert.equal(mockSb.storageObjects.size, 1);

      // 3. Citizen tracks complaint and receives signed Supabase Storage URL
      const trackRes = await citizen.get(`/track?id=${encodeURIComponent(complaintId)}`);
      assert.equal(trackRes.status, 200);
      assert.ok(trackRes.body.includes(complaintId));
      assert.match(trackRes.body, /object\/sign\/civicfix-images/);

      // 4. Admin loads hackathon demo data, confirms duplicate, updates status, checks analytics
      const demoRes = await admin.postForm('/admin/load-demo-data', { _csrf: dashCsrf });
      assert.equal(demoRes.status, 302);
      assert.ok(mockSb.tables.complaints.length >= 12);
      assert.ok(mockSb.tables.main_issues.length >= 5);

      const dupPage = await admin.get('/admin/duplicates');
      const dupCsrf = extractCsrfToken(dupPage.body);
      const confirmMatch = dupPage.body.match(/action="(\/admin\/suggestion\/\d+\/confirm)"/);
      assert.ok(confirmMatch);
      const confirmRes = await admin.postForm(confirmMatch[1], { _csrf: dupCsrf });
      assert.equal(confirmRes.status, 302);

      // Update status via /admin/issue/:id/status and verify citizen tracking reflects update
      const issue1 = await admin.get('/admin/issue/ISSUE-DEMO-001');
      const issue1Csrf = extractCsrfToken(issue1.body);
      const statusRes = await admin.postForm('/admin/issue/ISSUE-DEMO-001/status', {
        _csrf: issue1Csrf,
        status: 'In Progress',
        note: 'Road repair crew dispatched.',
      });
      assert.equal(statusRes.status, 302);

      const mergedCitizenTrack = await citizen.get('/track?id=DEMO-CF-011');
      assert.equal(mergedCitizenTrack.status, 200);
      assert.match(mergedCitizenTrack.body, /ISSUE-DEMO-001/);
      assert.match(mergedCitizenTrack.body, /In Progress/);
      assert.match(mergedCitizenTrack.body, /Road repair crew dispatched/);

      // Verify reject duplicate flow on a newly reported near-duplicate
      const dupCitizenForm = buildMultipartForm({
        citizen_name: 'Second Lamp Reporter',
        category: 'Streetlight',
        description: 'Broken streetlight pole outside school gate making area very dark.',
        location_name: 'School Gate Road',
        latitude: '17.91402',
        longitude: '77.53102',
      });
      await citizen.request('POST', '/report', {
        body: dupCitizenForm.body,
        headers: {
          'content-type': dupCitizenForm.contentType,
          'content-length': String(dupCitizenForm.body.length),
        },
      });
      const dupPage2 = await admin.get('/admin/duplicates');
      const rejectMatch = dupPage2.body.match(/action="(\/admin\/suggestion\/\d+\/reject)"/);
      assert.ok(rejectMatch, 'Pending duplicate suggestion reject form must exist');
      const rejectRes = await admin.postForm(rejectMatch[1], {
        _csrf: extractCsrfToken(dupPage2.body),
      });
      assert.equal(rejectRes.status, 302);

      // Verify admin complaint filters & analytics under Supabase
      for (const p of [
        '/admin/complaints?status=In%20Progress',
        '/admin/issues',
        '/admin/priority',
        '/admin/analytics',
      ]) {
        const res = await admin.get(p);
        assert.equal(res.status, 200, `Supabase GET ${p} failed`);
      }
    } finally {
      if (appServer) {
        await new Promise<void>((resolve) => appServer!.close(() => resolve()));
      }
      await new Promise<void>((resolve) => mockSb.server.close(() => resolve()));
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_KEY;
      else process.env.SUPABASE_KEY = prevKey;
      resetMemoryStoreForTests();
    }
  });
});
