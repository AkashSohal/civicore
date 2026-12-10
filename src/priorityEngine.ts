export const WEIGHT_SEVERITY = 0.4;
export const WEIGHT_REPORTS = 0.3;
export const WEIGHT_DURATION = 0.2;
export const WEIGHT_SAFETY = 0.1;

export const SEVERITY_SCORES: Record<string, number> = {
  Low: 25.0,
  Medium: 50.0,
  High: 75.0,
  Critical: 100.0,
};

export const SAFETY_SCORES: Record<string, number> = {
  Low: 20.0,
  Medium: 50.0,
  High: 80.0,
  Critical: 100.0,
};

export const CATEGORY_DEFAULT_SAFETY: Record<string, string> = {
  Pothole: 'High',
  Drainage: 'High',
  'Water Leakage': 'Medium',
  Streetlight: 'High',
  Garbage: 'Medium',
  'Public Infrastructure': 'Medium',
  Other: 'Medium',
};

export const REPORT_COUNT_CAP = 10;

export function clamp(value: number, minValue = 0.0, maxValue = 100.0): number {
  return Math.max(minValue, Math.min(maxValue, value));
}

function toTitleCase(str: string): string {
  const s = str.trim().toLowerCase();
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function normalizeSeverity(severity?: string | null): number {
  if (!severity) return SEVERITY_SCORES.Medium;
  const key = toTitleCase(String(severity));
  return SEVERITY_SCORES[key] ?? SEVERITY_SCORES.Medium;
}

export function normalizeReportCount(reportCount: number, cap = REPORT_COUNT_CAP): number {
  if (reportCount <= 1) return 0.0;
  const capped = Math.min(reportCount, cap);
  const score = (Math.log(capped) / Math.log(cap)) * 100.0;
  return Math.round(clamp(score) * 100) / 100;
}

export function normalizeUnresolvedDuration(
  createdAt?: string | null,
  status?: string | null,
  now?: Date
): number {
  if (String(status || '').trim().toLowerCase() === 'resolved') {
    return 0.0;
  }
  if (!createdAt) {
    return 0.0;
  }

  const currentNow = now ?? new Date();
  const createdDt = new Date(createdAt.includes('T') ? createdAt : createdAt.replace(' ', 'T'));
  if (Number.isNaN(createdDt.getTime())) {
    return 0.0;
  }

  const ageDays = Math.max(0.0, (currentNow.getTime() - createdDt.getTime()) / (1000 * 60 * 60 * 24));
  const score = (Math.min(ageDays, 30.0) / 30.0) * 100.0;
  return Math.round(clamp(score) * 100) / 100;
}

export function getDefaultSafetyLabel(category: string): string {
  return CATEGORY_DEFAULT_SAFETY[category] ?? 'Medium';
}

export function normalizeSafetyImpact(category: string, safetyImpact?: string | null): number {
  const label = safetyImpact || getDefaultSafetyLabel(category);
  const key = toTitleCase(String(label));
  return SAFETY_SCORES[key] ?? SAFETY_SCORES.Medium;
}

export function classifyPriority(score: number): string {
  if (score >= 80) return 'Critical';
  if (score >= 60) return 'High';
  if (score >= 40) return 'Medium';
  return 'Low';
}

export interface PriorityBreakdown {
  priority_score: number;
  priority_label: string;
  severity_score: number;
  report_score: number;
  duration_score: number;
  safety_score: number;
  weights: {
    severity: number;
    reports: number;
    duration: number;
    safety: number;
  };
  inputs: {
    severity: string;
    report_count: number;
    created_at: string;
    status: string;
    category: string;
    safety_impact: string;
  };
}

export function calculatePriorityScore(params: {
  severity: string;
  report_count: number;
  created_at: string;
  status: string;
  category: string;
  safety_impact?: string | null;
  now?: Date;
}): PriorityBreakdown {
  const severityScore = normalizeSeverity(params.severity);
  const reportScore = normalizeReportCount(params.report_count);
  const durationScore = normalizeUnresolvedDuration(params.created_at, params.status, params.now);
  const safetyScore = normalizeSafetyImpact(params.category, params.safety_impact);

  const rawScore =
    severityScore * WEIGHT_SEVERITY +
    reportScore * WEIGHT_REPORTS +
    durationScore * WEIGHT_DURATION +
    safetyScore * WEIGHT_SAFETY;

  const finalScore = Math.round(clamp(rawScore) * 100) / 100;

  return {
    priority_score: finalScore,
    priority_label: classifyPriority(finalScore),
    severity_score: severityScore,
    report_score: reportScore,
    duration_score: durationScore,
    safety_score: safetyScore,
    weights: {
      severity: WEIGHT_SEVERITY,
      reports: WEIGHT_REPORTS,
      duration: WEIGHT_DURATION,
      safety: WEIGHT_SAFETY,
    },
    inputs: {
      severity: params.severity,
      report_count: params.report_count,
      created_at: params.created_at,
      status: params.status,
      category: params.category,
      safety_impact: params.safety_impact || getDefaultSafetyLabel(params.category),
    },
  };
}
