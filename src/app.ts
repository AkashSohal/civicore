import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';

import { findDuplicateCandidates, getThresholds } from './aiEngine.js';
import { calculatePriorityScore, getDefaultSafetyLabel } from './priorityEngine.js';
import {
  attachSession,
  checkLoginRateLimit,
  clearLoginFailures,
  clearSessionCookie,
  recordLoginFailure,
  rotateSession,
  verifyOriginOrCsrf,
} from './session.js';
import {
  appendComplaintImages,
  claimInitialAdmin,
  ComplaintRecord,
  countReportsForIssue,
  createComplaint,
  createIssue,
  demoDataExists,
  generateComplaintId,
  generateIssueId,
  getAllComplaintsAdmin,
  getAllIssuesWithCounts,
  getAnalyticsData,
  getComplaintById,
  getDashboardStats,
  getDuplicateSuggestionById,
  getDuplicateSuggestions,
  getFilterOptions,
  getImagesForComplaint,
  getIssueById,
  getIssueForComplaint,
  getIssueWithDetails,
  getMapIssues,
  getOpenIssuesForMatching,
  getStats,
  getSuggestionsForComplaint,
  hasAnyAdminUser,
  isSupabaseConfigured,
  linkComplaintToIssue,
  loadHackathonDemoData,
  markIssueMerged,
  saveDuplicateSuggestion,
  setDuplicateSuggestionStatus,
  syncComplaintPriorityForIssue,
  transferIssueComplaints,
  updateIssue,
  updateIssuePriority,
  updateIssueStatus,
  uploadComplaintImage,
  verifyUser,
} from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BASE_DIR = path.resolve(__dirname, '..');
const UPLOADS_DIR = path.join(BASE_DIR, 'uploads');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGES = 5;
const ALLOWED_STATUSES = new Set(['Pending', 'In Progress', 'Resolved']);
const ALLOWED_SEVERITIES = new Set(['Low', 'Medium', 'High', 'Critical']);
const ALLOWED_SAFETY = new Set(['Low', 'Medium', 'High', 'Critical']);
const ALLOWED_CATEGORIES = new Set([
  'Pothole',
  'Garbage',
  'Streetlight',
  'Drainage',
  'Water Leakage',
  'Public Infrastructure',
  'Other',
]);

function flash(req: Request, message: string, category = 'info') {
  req.sessionData.flashes.push({ category, message });
}

function formatDatetime(value?: string | null): string {
  if (!value) return '—';
  const raw = String(value).trim();
  const parsed = new Date(raw.includes('T') ? raw : raw.replace(' ', 'T'));
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function validateImageMagicBytes(buf: Buffer, ext: string): boolean {
  if (!buf || buf.length < 12) return false;
  if (ext === 'jpg' || ext === 'jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === 'png') {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (ext === 'webp') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function sanitizeNextAdminUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/admin';
  const trimmed = raw.trim();
  if (
    trimmed.startsWith('/admin') &&
    !trimmed.startsWith('//') &&
    !trimmed.includes('\\') &&
    !/[\r\n\0]/.test(trimmed)
  ) {
    return trimmed;
  }
  return '/admin';
}

function getBackUrl(req: Request, fallback: string): string {
  const ref = req.get('referer');
  const expectedHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim().toLowerCase();
  if (ref) {
    try {
      const parsed = new URL(ref);
      if (parsed.host.toLowerCase() === expectedHost && parsed.pathname.startsWith('/admin')) {
        return parsed.pathname + parsed.search;
      }
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function getClientIp(req: Request): string {
  const fwd = req.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return req.ip || req.socket.remoteAddress || 'unknown';
}

async function recalculateIssuePriority(issueId: string) {
  const issue = await getIssueById(issueId);
  if (!issue) return null;
  if (issue.status === 'Merged') return issue;

  const reportCount = await countReportsForIssue(issueId);
  const result = calculatePriorityScore({
    severity: issue.severity || 'Medium',
    report_count: reportCount,
    created_at: issue.created_at,
    status: issue.status || 'Pending',
    category: issue.category || 'Other',
    safety_impact: issue.safety_impact,
  });

  await updateIssuePriority(issueId, result.priority_score, result.priority_label, reportCount);
  await syncComplaintPriorityForIssue(issueId, result.priority_label);
  return result;
}

async function recalculateAllOpenIssuePriorities() {
  const issues = await getOpenIssuesForMatching();
  for (const issue of issues) {
    await recalculateIssuePriority(issue.issue_id);
  }
}

async function createIssueForComplaint(complaintData: {
  complaint_id: string;
  category: string;
  description: string;
  location_name: string;
  latitude: number | null;
  longitude: number | null;
  created_at: string;
}): Promise<string> {
  const issueId = await generateIssueId();
  const now = complaintData.created_at;
  const severity = 'Medium';
  const safetyImpact = getDefaultSafetyLabel(complaintData.category);
  const title = `${complaintData.category} issue at ${complaintData.location_name}`;

  await createIssue({
    issue_id: issueId,
    category: complaintData.category,
    title,
    description: complaintData.description,
    location_name: complaintData.location_name,
    latitude: complaintData.latitude,
    longitude: complaintData.longitude,
    status: 'Pending',
    severity,
    safety_impact: safetyImpact,
    priority_score: 0,
    priority_label: 'Low',
    report_count: 1,
    representative_complaint_id: complaintData.complaint_id,
    created_at: now,
    updated_at: now,
    status_updated_at: now,
    admin_notes: '',
  });

  await linkComplaintToIssue(issueId, complaintData.complaint_id, 'Primary', {
    severity,
    safety_impact: safetyImpact,
  });
  await recalculateIssuePriority(issueId);
  return issueId;
}

async function detectAndStoreDuplicates(newComplaint: ComplaintRecord, sourceIssueId: string) {
  const existingIssues = (await getOpenIssuesForMatching()).filter(
    (i) => i.issue_id !== sourceIssueId
  );
  const candidates = findDuplicateCandidates(newComplaint, existingIssues);
  const saved = [];
  for (const candidate of candidates) {
    if (!candidate.target_issue_id) continue;
    const suggestionId = await saveDuplicateSuggestion({
      source_complaint_id: newComplaint.complaint_id,
      source_issue_id: sourceIssueId,
      target_issue_id: candidate.target_issue_id,
      category_score: candidate.category_score,
      location_score: candidate.location_score,
      description_score: candidate.description_score,
      distance_meters: candidate.distance_meters,
      combined_score: candidate.combined_score,
      classification: candidate.classification,
      created_at: new Date().toISOString(),
    });
    saved.push({ ...candidate, suggestion_id: suggestionId });
  }
  return saved;
}

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(BASE_DIR, 'views'));
  app.disable('x-powered-by');

  // Security headers (preserve iframe embeddability by omitting X-Frame-Options)
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use('/static', express.static(path.join(BASE_DIR, 'static')));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(attachSession);

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.locals.flashes = [...req.sessionData.flashes];
    req.sessionData.flashes = [];
    res.locals.dt = formatDatetime;
    res.locals.adminUsername = req.sessionData.admin_username || 'admin';
    res.locals.csrfToken = req.sessionData.csrfToken;
    res.locals.active_page = '';
    res.locals.dbMode = isSupabaseConfigured() ? 'Supabase PostgreSQL' : 'In-Memory Preview';
    next();
  });

  // Safe local uploads route with strict path confinement
  app.get('/uploads/:filename', (req: Request, res: Response) => {
    const rawName = String(req.params.filename || '');
    const safeName = path.basename(rawName);
    if (!safeName || safeName !== rawName || safeName.startsWith('.')) {
      return res.status(404).send('File not found.');
    }
    const resolved = path.resolve(UPLOADS_DIR, safeName);
    const baseWithSep = path.resolve(UPLOADS_DIR) + path.sep;
    if (!resolved.startsWith(baseWithSep) || !fs.existsSync(resolved)) {
      return res.status(404).send('File not found.');
    }
    return res.sendFile(resolved);
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: MAX_IMAGES,
    },
  });

  function adminRequired(req: Request, res: Response, next: NextFunction) {
    if (!req.sessionData.admin_logged_in) {
      flash(req, 'Please log in as admin to access this page.', 'warning');
      return res.redirect(`/admin?next=${encodeURIComponent(sanitizeNextAdminUrl(req.originalUrl))}`);
    }
    next();
  }

  function requireAdminCsrf(req: Request, res: Response, next: NextFunction) {
    if (!verifyOriginOrCsrf(req)) {
      return res.status(403).send('Forbidden: invalid request origin or security token.');
    }
    next();
  }

  // -------------------- PUBLIC ROUTES --------------------

  app.get(
    '/',
    asyncHandler(async (_req: Request, res: Response) => {
      const stats = await getStats();
      res.render('index', { stats, active_page: 'home' });
    })
  );

  app.get('/report', (_req: Request, res: Response) => {
    res.render('report', { errors: [], form_data: {}, active_page: 'report' });
  });

  app.post('/report', (req: Request, res: Response, next: NextFunction) => {
    const uploadMiddleware = upload.array('photos', MAX_IMAGES);
    uploadMiddleware(req, res, async (uploadErr: unknown) => {
      try {
        const errors: string[] = [];

        if (uploadErr) {
          if (uploadErr instanceof multer.MulterError) {
            if (uploadErr.code === 'LIMIT_FILE_SIZE') {
              errors.push('Uploaded files are too large. Please keep each image under 5 MB.');
            } else if (uploadErr.code === 'LIMIT_FILE_COUNT' || uploadErr.code === 'LIMIT_UNEXPECTED_FILE') {
              errors.push(`You can upload a maximum of ${MAX_IMAGES} images.`);
            } else {
              errors.push('Invalid file upload request.');
            }
          } else {
            errors.push('Failed to process uploaded images.');
          }
        }

        const body = req.body || {};
        const citizenName = typeof body.citizen_name === 'string' ? body.citizen_name.trim() : '';
        const mobileNumber = typeof body.mobile_number === 'string' ? body.mobile_number.trim() : '';
        const category = typeof body.category === 'string' ? body.category.trim() : '';
        const description = typeof body.description === 'string' ? body.description.trim() : '';
        const locationName = typeof body.location_name === 'string' ? body.location_name.trim() : '';
        const latitudeRaw = typeof body.latitude === 'string' ? body.latitude.trim() : '';
        const longitudeRaw = typeof body.longitude === 'string' ? body.longitude.trim() : '';

        if (!citizenName) {
          errors.push('Citizen name is required.');
        } else if (citizenName.length > 80) {
          errors.push('Citizen name is too long (max 80 characters).');
        }

        if (mobileNumber && !/^\d{10}$/.test(mobileNumber)) {
          errors.push('Mobile number must be a 10-digit number (or leave it blank).');
        }

        if (!category) {
          errors.push('Please select an issue category.');
        } else if (!ALLOWED_CATEGORIES.has(category)) {
          errors.push('Invalid issue category selected.');
        }

        if (!description) {
          errors.push('Issue description is required.');
        } else if (description.length < 10) {
          errors.push('Please provide a slightly more detailed description (at least 10 characters).');
        } else if (description.length > 1000) {
          errors.push('Description is too long (max 1000 characters).');
        }

        if (!locationName) {
          errors.push('Location/area name is required.');
        } else if (locationName.length > 120) {
          errors.push('Location name is too long (max 120 characters).');
        }

        let latValue: number | null = null;
        let lonValue: number | null = null;
        if (latitudeRaw) {
          const parsed = Number(latitudeRaw);
          if (!Number.isFinite(parsed) || parsed < -90 || parsed > 90) {
            errors.push('Latitude must be a valid coordinate between -90 and 90.');
          } else {
            latValue = parsed;
          }
        }
        if (longitudeRaw) {
          const parsed = Number(longitudeRaw);
          if (!Number.isFinite(parsed) || parsed < -180 || parsed > 180) {
            errors.push('Longitude must be a valid coordinate between -180 and 180.');
          } else {
            lonValue = parsed;
          }
        }

        const files = (req.files as Express.Multer.File[] | undefined) || [];
        if (files.length > MAX_IMAGES) {
          errors.push(`You can upload a maximum of ${MAX_IMAGES} images.`);
        }

        const validFiles: Array<{ file: Express.Multer.File; ext: string }> = [];
        for (const file of files) {
          const ext = path.extname(file.originalname || '').replace('.', '').toLowerCase();
          if (!ALLOWED_EXTENSIONS.has(ext)) {
            errors.push(`'${file.originalname}' is not allowed. Use JPG, JPEG, PNG, or WEBP.`);
            continue;
          }
          if (file.size > MAX_FILE_SIZE_BYTES) {
            errors.push(`'${file.originalname}' is larger than 5 MB.`);
            continue;
          }
          if (!validateImageMagicBytes(file.buffer, ext)) {
            errors.push(`'${file.originalname}' does not appear to be a valid image file.`);
            continue;
          }
          validFiles.push({ file, ext });
        }

        if (errors.length > 0) {
          return res.status(400).render('report', {
            errors,
            form_data: body,
            active_page: 'report',
          });
        }

        const complaintId = await generateComplaintId();
        const createdAt = new Date().toISOString();
        const complaintPayload = {
          complaint_id: complaintId,
          citizen_name: citizenName,
          mobile_number: mobileNumber,
          category,
          description,
          location_name: locationName,
          latitude: latValue,
          longitude: lonValue,
          status: 'Pending',
          priority: 'Normal',
          created_at: createdAt,
          status_updated_at: createdAt,
          latest_update_note: 'Complaint submitted and awaiting review.',
        };

        await createComplaint(complaintPayload);

        const uploadedPaths: string[] = [];
        for (const { file, ext } of validFiles) {
          const uniqueName = `${complaintId}_${crypto.randomBytes(6).toString('hex')}.${ext}`;
          const storagePath = `complaints/${complaintId}/${uniqueName}`;
          try {
            const savedPath = await uploadComplaintImage(
              file.buffer,
              storagePath,
              file.mimetype || `image/${ext === 'jpg' ? 'jpeg' : ext}`,
              UPLOADS_DIR
            );
            uploadedPaths.push(savedPath);
          } catch (imgErr) {
            console.error('Image upload failed for complaint', complaintId, imgErr);
            flash(
              req,
              'Complaint was saved, but one or more images could not be uploaded to storage.',
              'warning'
            );
          }
        }
        if (uploadedPaths.length > 0) {
          await appendComplaintImages(complaintId, uploadedPaths);
        }

        try {
          const issueId = await createIssueForComplaint(complaintPayload);
          const savedComplaint = await getComplaintById(complaintId);
          if (savedComplaint) {
            await detectAndStoreDuplicates(savedComplaint, issueId);
          }
        } catch (aiErr) {
          console.error('AI processing failed for complaint', complaintId, aiErr);
        }

        return res.redirect(`/success/${encodeURIComponent(complaintId)}`);
      } catch (err) {
        next(err);
      }
    });
  });

  app.get(
    '/success/:complaint_id',
    asyncHandler(async (req: Request, res: Response) => {
      const complaintId = String(req.params.complaint_id);
      const complaint = await getComplaintById(complaintId);
      if (!complaint) {
        flash(req, 'Complaint not found.', 'error');
        return res.redirect('/');
      }

      const images = await getImagesForComplaint(complaintId);
      let issue = await getIssueForComplaint(complaintId);
      const suggestions = await getSuggestionsForComplaint(complaintId);
      let priorityResult = null;
      if (issue) {
        priorityResult = await recalculateIssuePriority(issue.issue_id);
        issue = await getIssueForComplaint(complaintId);
      }

      return res.render('success', {
        complaint,
        images,
        issue,
        suggestions,
        priority_result: priorityResult,
        active_page: 'report',
      });
    })
  );

  async function handleTrackLookup(rawId: string, res: Response) {
    const queriedId = rawId.trim().toUpperCase().slice(0, 40);
    let complaint = null;
    let images: Awaited<ReturnType<typeof getImagesForComplaint>> = [];
    let notFound = false;
    let issue = null;
    let issueComplaints: ComplaintRecord[] = [];
    let suggestions: Awaited<ReturnType<typeof getSuggestionsForComplaint>> = [];

    if (queriedId && /^[A-Z0-9-]+$/.test(queriedId)) {
      complaint = await getComplaintById(queriedId);
      if (complaint) {
        images = await getImagesForComplaint(queriedId);
        const linked = await getIssueForComplaint(queriedId);
        if (linked) {
          await recalculateIssuePriority(linked.issue_id);
          const detailed = await getIssueWithDetails(linked.issue_id);
          issue = detailed;
          issueComplaints = detailed?.complaints || [];
          suggestions = detailed?.suggestions || [];
        }
      } else {
        notFound = true;
      }
    } else {
      notFound = true;
    }

    return res.render('track', {
      complaint,
      images,
      not_found: notFound,
      queried_id: queriedId,
      issue,
      issue_complaints: issueComplaints,
      suggestions,
      active_page: 'track',
    });
  }

  app.get(
    '/track',
    asyncHandler(async (req: Request, res: Response) => {
      const idParam = typeof req.query.id === 'string' ? req.query.id : '';
      if (idParam.trim()) {
        return handleTrackLookup(idParam, res);
      }
      return res.render('track', {
        complaint: null,
        images: [],
        not_found: false,
        queried_id: '',
        issue: null,
        issue_complaints: [],
        suggestions: [],
        active_page: 'track',
      });
    })
  );

  app.post(
    '/track',
    asyncHandler(async (req: Request, res: Response) => {
      const rawId = typeof req.body?.complaint_id === 'string' ? req.body.complaint_id : '';
      return handleTrackLookup(rawId, res);
    })
  );

  app.get('/about', (_req: Request, res: Response) => {
    res.render('about', { active_page: 'about' });
  });

  // -------------------- ADMIN AUTH --------------------

  app.post(
    '/admin/setup',
    requireAdminCsrf,
    asyncHandler(async (req: Request, res: Response) => {
      const setupRequired = !(await hasAnyAdminUser());
      if (!setupRequired) {
        return res.status(403).send('Admin setup is already complete.');
      }

      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmPassword = typeof req.body?.confirm_password === 'string' ? req.body.confirm_password : '';

      if (password !== confirmPassword) {
        return res.status(400).render('admin_login', {
          error: 'Passwords do not match.',
          nextUrl: '',
          setupRequired: true,
          active_page: 'admin',
        });
      }

      const result = await claimInitialAdmin(username, password);
      if (!result.ok) {
        return res.status(400).render('admin_login', {
          error: result.error || 'Could not complete setup.',
          nextUrl: '',
          setupRequired: true,
          active_page: 'admin',
        });
      }

      rotateSession(req, res, {
        admin_logged_in: true,
        admin_username: username,
        admin_role: 'admin',
      });
      flash(req, 'Admin account created and signed in.', 'success');
      return res.redirect('/admin');
    })
  );

  async function handleAdminLogin(req: Request, res: Response) {
    if (req.sessionData.admin_logged_in) {
      return res.redirect('/admin');
    }

    const setupRequired = !(await hasAnyAdminUser());
    let error: string | null = null;
    const nextUrl = sanitizeNextAdminUrl(req.query.next);

    if (req.method === 'POST') {
      if (!verifyOriginOrCsrf(req)) {
        return res.status(403).send('Forbidden: invalid request origin or security token.');
      }

      if (setupRequired) {
        return res.status(400).render('admin_login', {
          error: 'Please complete initial admin setup first.',
          nextUrl,
          setupRequired: true,
          active_page: 'admin',
        });
      }

      const clientIp = getClientIp(req);
      const limitCheck = checkLoginRateLimit(clientIp);
      if (!limitCheck.allowed) {
        return res.status(429).render('admin_login', {
          error: `Too many login attempts. Try again in ${limitCheck.retryAfterSec} seconds.`,
          nextUrl,
          setupRequired: false,
          active_page: 'admin',
        });
      }

      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const user = await verifyUser(username, password);

      if (user) {
        clearLoginFailures(clientIp);
        rotateSession(req, res, {
          admin_logged_in: true,
          admin_username: user.username,
          admin_role: user.role || 'admin',
        });
        flash(req, 'Welcome back, admin.', 'success');
        return res.redirect(nextUrl);
      }

      recordLoginFailure(clientIp);
      error = 'Invalid username or password.';
      return res.status(401).render('admin_login', {
        error,
        nextUrl,
        setupRequired: false,
        active_page: 'admin',
      });
    }

    return res.render('admin_login', {
      error,
      nextUrl,
      setupRequired,
      active_page: 'admin',
    });
  }

  app.all('/admin/login', asyncHandler(handleAdminLogin));

  app.get('/admin/logout', (req: Request, res: Response) => {
    rotateSession(req, res, { admin_logged_in: false });
    clearSessionCookie(req, res);
    flash(req, 'You have been logged out.', 'info');
    res.redirect('/admin');
  });

  // -------------------- ADMIN PAGES --------------------

  app.all(
    '/admin',
    asyncHandler(async (req: Request, res: Response) => {
      if (!req.sessionData.admin_logged_in) {
        return handleAdminLogin(req, res);
      }

      await recalculateAllOpenIssuePriorities();
      const [stats, allIssues, pendingSuggestions, mapIssues, demoLoaded] = await Promise.all([
        getDashboardStats(),
        getAllIssuesWithCounts(),
        getDuplicateSuggestions('Pending'),
        getMapIssues(),
        demoDataExists(),
      ]);

      const recentIssues = allIssues.slice(0, 6);
      const recentIssuePhotos = [];
      for (const issue of recentIssues) {
        try {
          const details = await getIssueWithDetails(issue.issue_id);
          if (details && details.photos && details.photos.length > 0) {
            recentIssuePhotos.push({ issue_id: issue.issue_id, photos: details.photos });
          }
        } catch {
          // Non-fatal
        }
      }

      return res.render('admin_dashboard', {
        stats,
        recent_issues: recentIssues,
        pending_suggestions: pendingSuggestions.slice(0, 6),
        map_issues: mapIssues,
        recent_issue_photos: recentIssuePhotos,
        demo_loaded: demoLoaded,
        active_admin_page: 'dashboard',
      });
    })
  );

  app.get(
    '/admin/complaints',
    adminRequired,
    asyncHandler(async (req: Request, res: Response) => {
      const filters = {
        q: typeof req.query.q === 'string' ? req.query.q.trim() : '',
        category: typeof req.query.category === 'string' ? req.query.category.trim() : '',
        status: typeof req.query.status === 'string' ? req.query.status.trim() : '',
        priority: typeof req.query.priority === 'string' ? req.query.priority.trim() : '',
        location: typeof req.query.location === 'string' ? req.query.location.trim() : '',
      };
      const sortBy = typeof req.query.sort_by === 'string' ? req.query.sort_by : 'created_at';
      const sortDir = typeof req.query.sort_dir === 'string' ? req.query.sort_dir : 'desc';

      const [complaintsList, options] = await Promise.all([
        getAllComplaintsAdmin(filters, sortBy, sortDir),
        getFilterOptions(),
      ]);

      res.render('admin_complaints', {
        complaints: complaintsList,
        filters,
        sort_by: sortBy,
        sort_dir: sortDir,
        options,
        active_admin_page: 'complaints',
      });
    })
  );

  app.get(
    '/admin/complaints/:complaint_id',
    adminRequired,
    asyncHandler(async (req: Request, res: Response) => {
      const complaintId = String(req.params.complaint_id);
      const complaint = await getComplaintById(complaintId);
      if (!complaint) {
        flash(req, 'Complaint not found.', 'error');
        return res.redirect('/admin/complaints');
      }
      const [images, linked, suggestions] = await Promise.all([
        getImagesForComplaint(complaintId),
        getIssueForComplaint(complaintId),
        getSuggestionsForComplaint(complaintId),
      ]);
      const issue = linked ? await getIssueWithDetails(linked.issue_id) : null;

      return res.render('admin_complaint_detail', {
        complaint,
        images,
        issue,
        suggestions,
        active_admin_page: 'complaints',
      });
    })
  );

  app.get(
    '/admin/issues',
    adminRequired,
    asyncHandler(async (_req: Request, res: Response) => {
      await recalculateAllOpenIssuePriorities();
      const issues = await getAllIssuesWithCounts();
      res.render('admin_issues', { issues, active_admin_page: 'issues' });
    })
  );

  app.get(
    '/admin/issue/:issue_id',
    adminRequired,
    asyncHandler(async (req: Request, res: Response) => {
      const issueId = String(req.params.issue_id);
      await recalculateIssuePriority(issueId);
      const issue = await getIssueWithDetails(issueId);
      if (!issue) {
        flash(req, 'Issue not found.', 'error');
        return res.redirect('/admin/issues');
      }

      let unresolvedDays = 0;
      try {
        const createdDt = issue.created_at ? new Date(issue.created_at) : null;
        const endDt = issue.status_updated_at ? new Date(issue.status_updated_at) : new Date();
        if (createdDt && !Number.isNaN(createdDt.getTime()) && !Number.isNaN(endDt.getTime())) {
          unresolvedDays = Math.max(0, Math.floor((endDt.getTime() - createdDt.getTime()) / 86400000));
        }
      } catch {
        unresolvedDays = 0;
      }
      issue.unresolved_days = unresolvedDays;

      return res.render('admin_issue_detail', { issue, active_admin_page: 'issues' });
    })
  );

  app.get(
    '/admin/duplicates',
    adminRequired,
    asyncHandler(async (_req: Request, res: Response) => {
      const suggestions = await getDuplicateSuggestions();
      const pending = suggestions.filter((s) => s.status === 'Pending');
      res.render('admin_duplicates', {
        suggestions,
        pending_suggestions: pending,
        thresholds: getThresholds(),
        active_admin_page: 'duplicates',
      });
    })
  );

  app.get(
    '/admin/priority',
    adminRequired,
    asyncHandler(async (_req: Request, res: Response) => {
      await recalculateAllOpenIssuePriorities();
      const issues = (await getAllIssuesWithCounts()).filter((i) => i.status !== 'Merged');
      for (const issue of issues) {
        issue.breakdown = calculatePriorityScore({
          severity: issue.severity || 'Medium',
          report_count: issue.linked_reports ?? issue.report_count ?? 1,
          created_at: issue.created_at,
          status: issue.status || 'Pending',
          category: issue.category || 'Other',
          safety_impact: issue.safety_impact,
        });
      }
      res.render('admin_priority', { issues, active_admin_page: 'priority' });
    })
  );

  app.get(
    '/admin/analytics',
    adminRequired,
    asyncHandler(async (_req: Request, res: Response) => {
      await recalculateAllOpenIssuePriorities();
      const [analytics, stats, mapIssues] = await Promise.all([
        getAnalyticsData(),
        getDashboardStats(),
        getMapIssues(),
      ]);
      res.render('admin_analytics', {
        analytics,
        stats,
        map_issues: mapIssues,
        active_admin_page: 'analytics',
      });
    })
  );

  // -------------------- ADMIN ACTIONS --------------------

  app.post(
    '/admin/issue/:issue_id/update',
    adminRequired,
    requireAdminCsrf,
    asyncHandler(async (req: Request, res: Response) => {
      const issueId = String(req.params.issue_id);
      const issue = await getIssueById(issueId);
      if (!issue) {
        flash(req, 'Issue not found.', 'error');
        return res.redirect('/admin');
      }

      const rawSeverity = typeof req.body?.severity === 'string' ? req.body.severity : issue.severity || 'Medium';
      const rawSafety = typeof req.body?.safety_impact === 'string' ? req.body.safety_impact : issue.safety_impact || 'Medium';
      const status = typeof req.body?.status === 'string' ? req.body.status : issue.status || 'Pending';
      const adminNotes =
        typeof req.body?.admin_notes === 'string'
          ? req.body.admin_notes.trim().slice(0, 1000)
          : (issue.admin_notes || '').trim();

      const severity = ALLOWED_SEVERITIES.has(rawSeverity) ? rawSeverity : 'Medium';
      const safetyImpact = ALLOWED_SAFETY.has(rawSafety) ? rawSafety : 'Medium';
      if (!ALLOWED_STATUSES.has(status)) {
        flash(req, 'Invalid status value.', 'error');
        return res.redirect(getBackUrl(req, `/admin/issue/${issueId}`));
      }

      const oldStatus = issue.status;
      await updateIssue(issueId, {
        severity,
        safety_impact: safetyImpact,
        admin_notes: adminNotes,
      });

      if (status !== oldStatus) {
        const note = `Status changed from ${oldStatus} to ${status} by admin.`;
        await updateIssueStatus(issueId, status, req.sessionData.admin_username || 'admin', note);
      }

      await recalculateIssuePriority(issueId);
      flash(req, 'Issue updated and priority recalculated.', 'success');
      return res.redirect(getBackUrl(req, `/admin/issue/${issueId}`));
    })
  );

  app.post(
    '/admin/issue/:issue_id/status',
    adminRequired,
    requireAdminCsrf,
    asyncHandler(async (req: Request, res: Response) => {
      const issueId = String(req.params.issue_id);
      const issue = await getIssueById(issueId);
      if (!issue) {
        flash(req, 'Issue not found.', 'error');
        return res.redirect('/admin');
      }

      const newStatus = typeof req.body?.status === 'string' ? req.body.status.trim() : '';
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
      if (!ALLOWED_STATUSES.has(newStatus)) {
        flash(req, 'Invalid status value.', 'error');
        return res.redirect(getBackUrl(req, `/admin/issue/${issueId}`));
      }

      const oldStatus = issue.status;
      if (newStatus === oldStatus && !note) {
        flash(req, 'No status change detected.', 'info');
        return res.redirect(getBackUrl(req, `/admin/issue/${issueId}`));
      }

      await updateIssueStatus(
        issueId,
        newStatus,
        req.sessionData.admin_username || 'admin',
        note || `Status changed from ${oldStatus} to ${newStatus}.`
      );
      await recalculateIssuePriority(issueId);
      flash(req, 'Status updated successfully.', 'success');
      return res.redirect(getBackUrl(req, `/admin/issue/${issueId}`));
    })
  );

  app.post(
    '/admin/suggestion/:suggestion_id/:action',
    adminRequired,
    requireAdminCsrf,
    asyncHandler(async (req: Request, res: Response) => {
      const suggestionId = Number(req.params.suggestion_id);
      const action = String(req.params.action);
      if (!Number.isInteger(suggestionId) || suggestionId <= 0) {
        flash(req, 'Invalid suggestion ID.', 'error');
        return res.redirect('/admin/duplicates');
      }

      const suggestion = await getDuplicateSuggestionById(suggestionId);
      if (!suggestion) {
        flash(req, 'Suggestion not found.', 'error');
        return res.redirect('/admin/duplicates');
      }

      if (suggestion.status !== 'Pending') {
        flash(req, 'This suggestion was already reviewed.', 'warning');
        return res.redirect(getBackUrl(req, '/admin/duplicates'));
      }

      if (action === 'confirm') {
        const sourceIssueId = suggestion.source_issue_id;
        const targetIssueId = suggestion.target_issue_id;
        if (sourceIssueId === targetIssueId) {
          flash(req, 'Invalid suggestion (same issue).', 'error');
          return res.redirect('/admin/duplicates');
        }

        const [sourceIssue, targetIssue] = await Promise.all([
          getIssueById(sourceIssueId),
          getIssueById(targetIssueId),
        ]);
        if (!sourceIssue || !targetIssue) {
          flash(req, 'One of the linked issues no longer exists.', 'error');
          return res.redirect('/admin/duplicates');
        }
        if (sourceIssue.status === 'Merged' || targetIssue.status === 'Merged') {
          await setDuplicateSuggestionStatus(suggestionId, 'Rejected');
          flash(req, 'One of these issues was already merged; suggestion closed.', 'warning');
          return res.redirect(getBackUrl(req, '/admin/duplicates'));
        }

        await transferIssueComplaints(sourceIssueId, targetIssueId);
        await markIssueMerged(sourceIssueId, targetIssueId);
        await setDuplicateSuggestionStatus(suggestionId, 'Confirmed');
        await recalculateIssuePriority(targetIssueId);
        await recalculateIssuePriority(sourceIssueId);
        flash(
          req,
          `Duplicate confirmed. Complaints from ${sourceIssueId} were linked to ${targetIssueId}.`,
          'success'
        );
      } else if (action === 'reject') {
        await setDuplicateSuggestionStatus(suggestionId, 'Rejected');
        flash(req, 'Duplicate suggestion rejected. No complaints were merged.', 'info');
      } else {
        flash(req, 'Invalid action.', 'error');
      }

      return res.redirect(getBackUrl(req, '/admin/duplicates'));
    })
  );

  app.post(
    '/admin/recalculate',
    adminRequired,
    requireAdminCsrf,
    asyncHandler(async (req: Request, res: Response) => {
      await recalculateAllOpenIssuePriorities();
      flash(req, 'Priority scores recalculated for all open issues.', 'success');
      return res.redirect(getBackUrl(req, '/admin'));
    })
  );

  app.post(
    '/admin/load-demo-data',
    adminRequired,
    requireAdminCsrf,
    asyncHandler(async (req: Request, res: Response) => {
      if (await demoDataExists()) {
        flash(req, 'Hackathon demo data is already loaded. No changes were made.', 'warning');
        return res.redirect(getBackUrl(req, '/admin'));
      }

      let demoImagePath = 'DEMO_PLACEHOLDER_SAMPLE_NOT_REAL_EVIDENCE.png';
      const placeholderLocal = path.join(BASE_DIR, 'static', 'images', 'demo_placeholder.png');
      if (isSupabaseConfigured()) {
        const demoStoragePath = 'demo/DEMO_PLACEHOLDER_SAMPLE_NOT_REAL_EVIDENCE.png';
        try {
          if (fs.existsSync(placeholderLocal)) {
            await uploadComplaintImage(
              fs.readFileSync(placeholderLocal),
              demoStoragePath,
              'image/png',
              UPLOADS_DIR,
              { upsert: true }
            );
            demoImagePath = demoStoragePath;
          }
        } catch {
          // Non-fatal if already exists or bucket unreachable
          demoImagePath = demoStoragePath;
        }
      } else {
        const targetLocal = path.join(UPLOADS_DIR, 'DEMO_PLACEHOLDER_SAMPLE_NOT_REAL_EVIDENCE.png');
        if (fs.existsSync(placeholderLocal) && !fs.existsSync(targetLocal)) {
          fs.copyFileSync(placeholderLocal, targetLocal);
        }
        demoImagePath = '/uploads/DEMO_PLACEHOLDER_SAMPLE_NOT_REAL_EVIDENCE.png';
      }

      const result = await loadHackathonDemoData(demoImagePath);
      if (result.inserted) {
        await recalculateAllOpenIssuePriorities();
        flash(
          req,
          'Hackathon demo data loaded successfully (labelled DEMO records). Existing complaints were not changed.',
          'success'
        );
      } else {
        flash(req, 'Hackathon demo data is already loaded. No changes were made.', 'warning');
      }
      return res.redirect(getBackUrl(req, '/admin'));
    })
  );

  // Error handler: never leak raw stack traces or database internals
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[CivicFix] Request error:', err);
    res.status(500).send('An unexpected server error occurred. Please try again later.');
  });

  return app;
}
