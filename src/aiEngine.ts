export const MAX_DISTANCE_METERS = 100.0;
export const STRONG_DUPLICATE_THRESHOLD = 75.0;
export const POSSIBLE_DUPLICATE_THRESHOLD = 50.0;

export const WEIGHT_LOCATION = 0.5;
export const WEIGHT_DESCRIPTION = 0.35;
export const WEIGHT_CATEGORY = 0.15;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'and', 'or', 'but', 'if', 'then', 'so', 'because', 'as', 'of', 'at',
  'by', 'for', 'with', 'about', 'into', 'through', 'during', 'before',
  'after', 'above', 'below', 'to', 'from', 'up', 'down', 'in', 'out',
  'on', 'off', 'over', 'under', 'again', 'further', 'here', 'there',
  'when', 'where', 'why', 'how', 'all', 'each', 'few', 'more', 'most',
  'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same',
  'than', 'too', 'very', 'can', 'will', 'just', 'should', 'now', 'it',
  'its', 'this', 'that', 'these', 'those', 'i', 'you', 'he', 'she',
  'they', 'we', 'them', 'his', 'her', 'their', 'our', 'my', 'your',
  'me', 'us', 'near', 'has', 'have', 'had', 'do', 'does', 'did',
]);

export function preprocessText(text: string): string {
  if (!text) return '';
  const cleaned = text.toLowerCase().replace(/[^a-z\s]/g, ' ');
  const tokens = cleaned
    .split(/\s+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
  return tokens.join(' ');
}

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const radiusEarthM = 6371000.0;
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const deltaPhi = toRad(lat2 - lat1);
  const deltaLambda = toRad(lon2 - lon1);

  const a =
    Math.sin(deltaPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return radiusEarthM * c;
}

export function calculateLocationScore(
  lat1: number | null | undefined,
  lon1: number | null | undefined,
  lat2: number | null | undefined,
  lon2: number | null | undefined,
  maxDistanceMeters = MAX_DISTANCE_METERS
): {
  distance_meters: number | null;
  location_score: number;
  has_coordinates: boolean;
} {
  if (
    lat1 === null ||
    lat1 === undefined ||
    lon1 === null ||
    lon1 === undefined ||
    lat2 === null ||
    lat2 === undefined ||
    lon2 === null ||
    lon2 === undefined ||
    Number.isNaN(Number(lat1)) ||
    Number.isNaN(Number(lon1)) ||
    Number.isNaN(Number(lat2)) ||
    Number.isNaN(Number(lon2))
  ) {
    return {
      distance_meters: null,
      location_score: 50.0,
      has_coordinates: false,
    };
  }

  const distance = haversineDistanceMeters(
    Number(lat1),
    Number(lon1),
    Number(lat2),
    Number(lon2)
  );
  const score =
    distance >= maxDistanceMeters
      ? 0.0
      : (1 - distance / maxDistanceMeters) * 100.0;

  return {
    distance_meters: Math.round(distance * 100) / 100,
    location_score: Math.round(Math.max(0.0, Math.min(100.0, score)) * 100) / 100,
    has_coordinates: true,
  };
}

export function calculateDescriptionSimilarity(text1: string, text2: string): number {
  const clean1 = preprocessText(text1);
  const clean2 = preprocessText(text2);

  if (!clean1 || !clean2) {
    return 0.0;
  }

  const tokens1 = clean1.split(/\s+/).filter(Boolean);
  const tokens2 = clean2.split(/\s+/).filter(Boolean);
  if (tokens1.length === 0 || tokens2.length === 0) {
    return 0.0;
  }

  // TF-IDF with scikit-learn smooth IDF: idf(t) = ln((1 + n) / (1 + df(t))) + 1
  const vocab = Array.from(new Set([...tokens1, ...tokens2]));
  const nDocs = 2;

  const tf1 = new Map<string, number>();
  const tf2 = new Map<string, number>();
  for (const t of tokens1) tf1.set(t, (tf1.get(t) ?? 0) + 1);
  for (const t of tokens2) tf2.set(t, (tf2.get(t) ?? 0) + 1);

  let dot = 0;
  let norm1Sq = 0;
  let norm2Sq = 0;

  for (const term of vocab) {
    const c1 = tf1.get(term) ?? 0;
    const c2 = tf2.get(term) ?? 0;
    const df = (c1 > 0 ? 1 : 0) + (c2 > 0 ? 1 : 0);
    const idf = Math.log((1 + nDocs) / (1 + df)) + 1;
    const w1 = c1 * idf;
    const w2 = c2 * idf;
    dot += w1 * w2;
    norm1Sq += w1 * w1;
    norm2Sq += w2 * w2;
  }

  if (norm1Sq === 0 || norm2Sq === 0) {
    return 0.0;
  }

  const cosine = dot / (Math.sqrt(norm1Sq) * Math.sqrt(norm2Sq));
  return Math.round(cosine * 100.0 * 100) / 100;
}

export function calculateCategoryScore(category1: string, category2: string): number {
  if (!category1 || !category2) return 0.0;
  return category1.trim().toLowerCase() === category2.trim().toLowerCase() ? 100.0 : 0.0;
}

export function classifyMatch(combinedScore: number): string {
  if (combinedScore >= STRONG_DUPLICATE_THRESHOLD) return 'Strong Potential Duplicate';
  if (combinedScore >= POSSIBLE_DUPLICATE_THRESHOLD) return 'Possible Duplicate';
  return 'Separate Complaint';
}

export interface DuplicateCandidate {
  source_complaint_id?: string;
  target_complaint_id?: string;
  target_issue_id?: string;
  category_match: number;
  category_score: number;
  distance_meters: number | null;
  location_score: number;
  description_score: number;
  combined_score: number;
  classification: string;
  has_coordinates: boolean;
}

export function compareComplaints(
  newComplaint: {
    complaint_id?: string;
    category?: string;
    description?: string;
    latitude?: number | null;
    longitude?: number | null;
  },
  existingComplaint: {
    complaint_id?: string;
    category?: string;
    description?: string;
    latitude?: number | null;
    longitude?: number | null;
  }
): DuplicateCandidate {
  const categoryScore = calculateCategoryScore(
    newComplaint.category || '',
    existingComplaint.category || ''
  );

  const locationResult = calculateLocationScore(
    newComplaint.latitude,
    newComplaint.longitude,
    existingComplaint.latitude,
    existingComplaint.longitude,
    MAX_DISTANCE_METERS
  );

  const descriptionScore = calculateDescriptionSimilarity(
    newComplaint.description || '',
    existingComplaint.description || ''
  );

  const combinedScore =
    Math.round(
      (locationResult.location_score * WEIGHT_LOCATION +
        descriptionScore * WEIGHT_DESCRIPTION +
        categoryScore * WEIGHT_CATEGORY) *
        100
    ) / 100;

  return {
    source_complaint_id: newComplaint.complaint_id,
    target_complaint_id: existingComplaint.complaint_id,
    category_match: categoryScore === 100.0 ? 1 : 0,
    category_score: categoryScore,
    distance_meters: locationResult.distance_meters,
    location_score: locationResult.location_score,
    description_score: descriptionScore,
    combined_score: combinedScore,
    classification: classifyMatch(combinedScore),
    has_coordinates: locationResult.has_coordinates,
  };
}

export function findDuplicateCandidates(
  newComplaint: {
    complaint_id?: string;
    category?: string;
    description?: string;
    latitude?: number | null;
    longitude?: number | null;
  },
  existingIssues: Array<{
    issue_id: string;
    category: string;
    representative_complaint_id?: string | null;
    representative_description?: string;
    description?: string;
    latitude?: number | null;
    longitude?: number | null;
  }>,
  minScore = POSSIBLE_DUPLICATE_THRESHOLD
): DuplicateCandidate[] {
  const candidates: DuplicateCandidate[] = [];

  for (const issue of existingIssues) {
    if (issue.representative_complaint_id === newComplaint.complaint_id) {
      continue;
    }
    if (
      String(issue.category || '').trim().toLowerCase() !==
      String(newComplaint.category || '').trim().toLowerCase()
    ) {
      continue;
    }

    const representative = {
      complaint_id: issue.representative_complaint_id || undefined,
      category: issue.category,
      description: issue.representative_description ?? issue.description ?? '',
      latitude: issue.latitude,
      longitude: issue.longitude,
    };

    const result = compareComplaints(newComplaint, representative);
    result.target_issue_id = issue.issue_id;

    if (result.distance_meters !== null && result.distance_meters > MAX_DISTANCE_METERS) {
      continue;
    }

    if (result.combined_score >= minScore) {
      candidates.push(result);
    }
  }

  candidates.sort((a, b) => b.combined_score - a.combined_score);
  return candidates;
}

export function getThresholds() {
  return {
    max_distance_meters: MAX_DISTANCE_METERS,
    strong_duplicate_threshold: STRONG_DUPLICATE_THRESHOLD,
    possible_duplicate_threshold: POSSIBLE_DUPLICATE_THRESHOLD,
    weight_location: WEIGHT_LOCATION,
    weight_description: WEIGHT_DESCRIPTION,
    weight_category: WEIGHT_CATEGORY,
  };
}
