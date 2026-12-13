import { DAY_MS, vietnamDateTime } from "@/lib/report-time";

export const P99_MIN_SAMPLES = 20;
export const P99_TRIM_FRACTION = 0.01;

export type BarScale = {
  readonly ceiling: number;
  readonly samples: number;
  readonly insufficientData: boolean;
  readonly overCount: number;
  readonly clampIndices: readonly number[];
  readonly allZero: boolean;
};

function sanitizeValue(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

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
  readonly label: string;
  readonly value: number;
  readonly ratio: number | null;
  readonly overRequest: boolean;
};

function sanitizeCount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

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
