import { DAY_MS, vietnamDateTime } from "@/lib/report-time";

export const P99_MIN_SAMPLES = 20;
export const P99_TRIM_FRACTION = 0.01;

export type BarScale = {
  /** Y-axis ceiling. Integer. 0 iff allZero. */
  readonly ceiling: number;
  /** Number of NON-ZERO values considered. Zeros are excluded from the percentile sample. */
  readonly samples: number;
  /** true iff samples < P99_MIN_SAMPLES — then ceiling is the plain max and nothing is clipped. */
  readonly insufficientData: boolean;
  /** Number of values strictly greater than `ceiling`. */
  readonly overCount: number;
  /** Indices (into the input array, ascending) of the clamped bars. */
  readonly clampIndices: readonly number[];
  /** true iff every value is 0. */
  readonly allZero: boolean;
};

/** Coerces a value to a usable count: NaN/Infinity/negative become 0. */
function sanitizeValue(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Why this is NOT a textbook (nearest-rank) P99:
 * For n < 100 the nearest-rank P99 is ceil(0.99 * n)-th order statistic, which for every
 * n < 100 collapses onto the maximum — precisely the single spike the design wants to clip
 * (docs/thiet-ke-admin-dashboard.md §5.2). This estimator instead always discards at least
 * one sample (the top order statistic) before taking the max, so a lone spike cannot flatten
 * every ordinary day, while the discarded bars stay visible as clamped columns.
 */
export function computeBarScale(values: readonly number[]): BarScale {
  const clean = values.map(sanitizeValue);
  const nonZero = clean.filter((value) => value > 0).sort((a, b) => a - b);
  const samples = nonZero.length;

  if (samples === 0) {
    return { ceiling: 0, samples: 0, insufficientData: true, overCount: 0, clampIndices: [], allZero: true };
  }

  let ceiling: number;
  let insufficientData: boolean;

  if (samples < P99_MIN_SAMPLES) {
    ceiling = nonZero[samples - 1] ?? 0;
    insufficientData = true;
  } else {
    const drop = Math.max(1, Math.ceil(samples * P99_TRIM_FRACTION));
    ceiling = Math.max(1, nonZero[samples - 1 - drop] ?? 0);
    insufficientData = false;
  }

  const clampIndices: number[] = [];
  for (let index = 0; index < clean.length; index += 1) {
    if ((clean[index] ?? 0) > ceiling) clampIndices.push(index);
  }

  return {
    ceiling,
    samples,
    insufficientData,
    overCount: clampIndices.length,
    clampIndices,
    allZero: false,
  };
}

/**
 * "DD/MM" label per day for a bar series, derived from the window start and its length.
 *
 * Takes the ISO string instead of calling Date.now() so this module stays pure and testable.
 * Days are labelled in the same Vietnamese time zone as the buckets, never from
 * the host locale — a label that disagreed with its own bucket would be worse than no label.
 */
export function buildDayLabels(startIso: string, count: number): readonly string[] {
  const startMs = Date.parse(startIso);
  if (!Number.isFinite(startMs) || count <= 0) return [];
  const labels: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const day = vietnamDateTime(new Date(startMs + index * DAY_MS));
    const dd = day.slice(8, 10);
    const mm = day.slice(5, 7);
    labels.push(`${dd}/${mm}`);
  }
  return labels;
}

export type FunnelStageInput = {
  readonly request?: number;
  readonly landingView?: number;
  readonly redirect?: number;
};

export type FunnelStageRow = {
  readonly key: "REQUEST" | "LANDING_VIEW" | "REDIRECT";
  /** Vietnamese label, see below. */
  readonly label: string;
  /** Sanitised to a finite >= 0 integer. */
  readonly value: number;
  /** value / request, or null when request === 0. NOT clamped. */
  readonly ratio: number | null;
  /** true iff ratio !== null && ratio > 1 — an inconsistent funnel, highlighted, never hidden. */
  readonly overRequest: boolean;
};

function sanitizeCount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

/**
 * Always returns exactly three rows in the fixed order REQUEST, LANDING_VIEW, REDIRECT.
 * A missing key, null and undefined all become value 0 — a missing stage is rendered as a
 * present stage with 0, never omitted and never an exception.
 */
export function computeFunnelStages(input: FunnelStageInput | null | undefined): readonly FunnelStageRow[] {
  const request = sanitizeCount(input?.request);
  const landingView = sanitizeCount(input?.landingView);
  const redirect = sanitizeCount(input?.redirect);

  const makeRow = (key: FunnelStageRow["key"], label: string, value: number): FunnelStageRow => {
    const ratio = request > 0 ? value / request : null;
    return {
      key,
      label,
      value,
      ratio,
      overRequest: ratio !== null && ratio > 1,
    };
  };

  return [
    makeRow("REQUEST", "Yêu cầu (REQUEST)", request),
    makeRow("LANDING_VIEW", "Xem trang đích (LANDING_VIEW)", landingView),
    makeRow("REDIRECT", "Chuyển hướng (REDIRECT)", redirect),
  ];
}
