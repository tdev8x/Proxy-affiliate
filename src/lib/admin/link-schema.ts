import { normalizeCountry } from "@/lib/rotator/geo";
import { canonicalizeUrl } from "@/lib/rotator/url-hash";

/**
 * Pure validation for the AffiliateLink admin contract. Mirrors campaign-schema.ts: no
 * server-only, no Prisma, no React, no zod — plain TS, all-errors-at-once, Vietnamese
 * messages. URL checks use the scheme chokepoint canonicalizeUrl, so an admin-created
 * destinationUrl can never be a scheme the rotator would refuse to serve.
 *
 * Existence of campaignId is NOT checked here; that belongs to the mutation layer (links.ts),
 * which is the only layer with a DB handle. Parse = shape only.
 */

const MAX_TAGS = 32;
const MAX_TAG_CHARS = 64;
const MAX_WEIGHT = 10_000;

export const LINK_PROVIDERS = ["SHOPEE", "LAZADA", "TIKTOK_SHOP", "OTHER"] as const;
export const LINK_ROLES = ["HUB", "DEAL"] as const;

export type LinkProvider = (typeof LINK_PROVIDERS)[number];
export type LinkRoleValue = (typeof LINK_ROLES)[number];

export type LinkInput = {
  readonly campaignId: string;
  readonly label: string;
  readonly destinationUrl: string;
  readonly provider: LinkProvider;
  readonly countryCode?: string | null;
  readonly weight: number;
  readonly role: LinkRoleValue;
  readonly tags: readonly string[];
  readonly isActive: boolean;
};

export type LinkParseResult =
  | { readonly ok: true; readonly value: LinkInput }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** string (comma-separated) or array of strings. Returns null when the input is unusable. */
function coerceTags(input: unknown): readonly string[] | null {
  if (Array.isArray(input)) {
    return input.every((item) => typeof item === "string") ? (input as readonly string[]) : null;
  }
  if (typeof input === "string") {
    return input.split(",");
  }
  return null;
}

export function parseLinkInput(raw: unknown): LinkParseResult {
  const record = isPlainObject(raw) ? raw : {};
  const errors: Record<string, string> = {};

  // --- campaignId (shape only; existence is a mutation-layer concern) ---
  const campaignIdRaw = record.campaignId;
  let campaignIdValue = "";
  if (typeof campaignIdRaw === "string" && campaignIdRaw.trim().length > 0) {
    campaignIdValue = campaignIdRaw.trim();
  } else {
    errors.campaignId = "Chiến dịch không hợp lệ.";
  }

  // --- label ---
  const labelRaw = record.label;
  let labelValue = "";
  if (typeof labelRaw === "string") {
    const trimmed = labelRaw.trim();
    if (trimmed.length >= 1 && trimmed.length <= 200) {
      labelValue = trimmed;
    } else {
      errors.label = "Nhãn bắt buộc, từ 1 đến 200 ký tự (sau khi trim).";
    }
  } else {
    errors.label = "Nhãn bắt buộc, từ 1 đến 200 ký tự (sau khi trim).";
  }

  // --- destinationUrl ---
  const urlRaw = record.destinationUrl;
  let destinationUrlValue = "";
  if (typeof urlRaw === "string") {
    try {
      canonicalizeUrl(urlRaw);
      destinationUrlValue = urlRaw;
    } catch {
      errors.destinationUrl = "URL đích phải là đường dẫn tuyệt đối http hoặc https.";
    }
  } else {
    errors.destinationUrl = "URL đích phải là đường dẫn tuyệt đối http hoặc https.";
  }

  const rawCountry = record.countryCode;
  const countryCode = normalizeCountry(rawCountry);
  if (rawCountry != null && countryCode === null && !(typeof rawCountry === "string" && !rawCountry.trim())) {
    errors.countryCode = "Nhập mã quốc gia gồm hai chữ cái, ví dụ VN, hoặc để trống.";
  }

  // --- provider ---
  const providerRaw = record.provider;
  let provider: LinkProvider = "OTHER";
  if (providerRaw === undefined || providerRaw === null) {
    provider = "OTHER";
  } else if (typeof providerRaw === "string" && (LINK_PROVIDERS as readonly string[]).includes(providerRaw)) {
    provider = providerRaw as LinkProvider;
  } else {
    errors.provider = "Nền tảng không hợp lệ.";
  }

  // --- weight ---
  const weightRaw = record.weight;
  let weight = 0;
  let weightValid = false;
  if (typeof weightRaw === "number" && Number.isInteger(weightRaw) && weightRaw >= 0 && weightRaw <= MAX_WEIGHT) {
    weight = weightRaw;
    weightValid = true;
  }
  if (!weightValid) {
    errors.weight = "Trọng số phải là số nguyên từ 0 đến 10 000.";
  }

  // --- role ---
  const roleRaw = record.role;
  let role: LinkRoleValue = "DEAL";
  if (roleRaw === undefined || roleRaw === null) {
    role = "DEAL";
  } else if (typeof roleRaw === "string" && (LINK_ROLES as readonly string[]).includes(roleRaw)) {
    role = roleRaw as LinkRoleValue;
  } else {
    errors.role = "Vai trò phải là HUB hoặc DEAL.";
  }

  // --- tags ---
  const coerced = coerceTags(record.tags);
  let tags: string[] = [];
  if (coerced === null) {
    errors.tags = "Danh sách thẻ phải là chuỗi (cách bằng dấu phẩy) hoặc mảng các chuỗi.";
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
      errors.tags = "Mỗi thẻ tối đa 64 ký tự và không được chứa dấu phẩy.";
    } else if (normalized.length > MAX_TAGS) {
      errors.tags = `Tối đa ${MAX_TAGS} thẻ.`;
    } else {
      tags = normalized;
    }
  }

  // --- isActive ---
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
    return { ok: false as const, errors } as LinkParseResult;
  }

  return {
    ok: true as const,
    value: {
      campaignId: campaignIdValue,
      label: labelValue,
      destinationUrl: destinationUrlValue,
      provider,
      ...(rawCountry !== undefined ? { countryCode } : {}),
      weight,
      role,
      tags,
      isActive,
    },
  };
}
