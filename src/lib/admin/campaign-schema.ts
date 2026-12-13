import { z } from "zod";

import { isServedUrl } from "@/lib/rotator/url-hash";

export const SLUG_PATTERN = /^[a-z0-9-]{1,64}$/;

const MAX_TAGS = 32;
const MAX_TAG_CHARS = 64;

export type CampaignInput = {
  readonly slug: string;
  readonly name: string;
  readonly timezone: string;
  readonly startAt: Date | null;
  readonly endAt: Date | null;
  readonly fallbackUrl: string | null;
  readonly preferredTags: readonly string[];
  readonly isActive: boolean;
};

export type CampaignParseResult =
  | { readonly ok: true; readonly value: CampaignInput }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOptionalDate(input: unknown): { readonly ok: boolean; readonly value: Date | null } {
  if (input === null || input === undefined || input === "") {
    return { ok: true, value: null };
  }
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? { ok: false, value: null } : { ok: true, value: input };
  }
  if (typeof input !== "string") {
    return { ok: false, value: null };
  }
  const ms = Date.parse(input);
  if (Number.isNaN(ms)) {
    return { ok: false, value: null };
  }
  const parsed = new Date(ms);
  return Number.isNaN(parsed.getTime()) ? { ok: false, value: null } : { ok: true, value: parsed };
}

function coerceTags(input: unknown): readonly string[] | null {
  if (Array.isArray(input)) {
    return input.every((item) => typeof item === "string") ? (input as readonly string[]) : null;
  }
  if (typeof input === "string") {
    return input.split(",");
  }
  return null;
}

export function parseCampaignInput(raw: unknown): CampaignParseResult {
  const record = isPlainObject(raw) ? raw : {};
  const errors: Record<string, string> = {};

  const slugRaw = record.slug;
  const slugParsed = z.string().regex(SLUG_PATTERN).safeParse(slugRaw);
  let slugValue = "";
  if (slugParsed.success) {
    slugValue = slugParsed.data;
  } else {
    errors.slug = "Slug chỉ được chứa chữ thường, số và dấu gạch ngang, từ 1 đến 64 ký tự.";
  }

  const nameRaw = record.name;
  const nameParsed = z.string().trim().min(1).max(200).safeParse(nameRaw);
  let nameValue = "";
  if (nameParsed.success) {
    nameValue = nameParsed.data;
  } else {
    errors.name = "Tên chiến dịch bắt buộc, từ 1 đến 200 ký tự (sau khi trim).";
  }

  const tzRaw = record.timezone;
  let tzValue = "";
  let tzValid = false;
  if (typeof tzRaw === "string" && tzRaw.trim().length > 0) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tzRaw });
      tzValid = true;
      tzValue = tzRaw;
    } catch {
    }
  }
  if (!tzValid) {
    errors.timezone = "Múi giờ không hợp lệ (phải là múi giờ IANA, ví dụ Asia/Ho_Chi_Minh).";
  }

  const startRes = parseOptionalDate(record.startAt);
  const endRes = parseOptionalDate(record.endAt);
  let startAt: Date | null = null;
  let endAt: Date | null = null;
  if (!startRes.ok) {
    errors.startAt = "Thời gian bắt đầu không hợp lệ (rỗng, null hoặc ISO-8601).";
  } else {
    startAt = startRes.value ?? null;
  }
  if (!endRes.ok) {
    errors.endAt = "Thời gian kết thúc không hợp lệ (rỗng, null hoặc ISO-8601).";
  } else {
    endAt = endRes.value ?? null;
  }
  if (startAt !== null && endAt !== null && !(startAt.getTime() < endAt.getTime())) {
    errors.window = "Thời gian bắt đầu phải sớm hơn thời gian kết thúc (cửa sổ không được bằng không).";
  }

  const fbRaw = record.fallbackUrl;
  let fallbackUrl: string | null = null;
  let fbValid = true;
  if (fbRaw === null || fbRaw === undefined || fbRaw === "") {
    fallbackUrl = null;
  } else if (typeof fbRaw === "string" && isServedUrl(fbRaw.trim())) {
    fallbackUrl = fbRaw.trim();
  } else {
    fbValid = false;
  }
  if (!fbValid) {
    errors.fallbackUrl = "URL fallback phải là đường dẫn tuyệt đối http hoặc https.";
  }

  const tagInput = record.preferredTags;
  const coerced = coerceTags(tagInput);
  let preferredTags: string[] = [];
  if (coerced === null) {
    errors.preferredTags = "Danh sách thẻ phải là chuỗi (cách bằng dấu phẩy) hoặc mảng các chuỗi.";
  } else {
    const normalized: string[] = [];
    let badTag = false;
    for (const rawTag of coerced) {
      const tag = rawTag.trim();
      if (tag.length === 0) continue;
      if (tag.includes(",") || tag.length > MAX_TAG_CHARS) {
        badTag = true;
        break;
      }
      if (!normalized.includes(tag)) {
        normalized.push(tag);
      }
    }
    if (badTag) {
      errors.preferredTags = "Mỗi thẻ tối đa 64 ký tự và không được chứa dấu phẩy.";
    } else if (normalized.length > MAX_TAGS) {
      errors.preferredTags = `Tối đa ${MAX_TAGS} thẻ.`;
    } else {
      preferredTags = normalized;
    }
  }

  const activeRaw = record.isActive;
  let isActive = true;
  if (activeRaw === undefined) {
    isActive = true;
  } else if (typeof activeRaw === "boolean") {
    isActive = activeRaw;
  } else {
    errors.isActive = "Trạng thái phải là true hoặc false.";
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false as const, errors } as CampaignParseResult;
  }

  return {
    ok: true as const,
    value: {
      slug: slugValue,
      name: nameValue,
      timezone: tzValue,
      startAt,
      endAt,
      fallbackUrl,
      preferredTags,
      isActive,
    },
  };
}
