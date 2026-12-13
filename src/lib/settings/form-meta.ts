import type { SettingKey } from "@/lib/settings/keys";

/**
 * Client-safe form metadata for the 15 settings keys.
 *
 * This module is imported by a Client Component, so it must never pull in server-only code:
 * no `server-only`, no value import of registry.ts, no zod runtime. The only settings import is
 * the erased `import type { SettingKey }`. The duplication of the 15-key list is deliberate —
 * the registry is the server authority and this is the UI view of it — and is locked by the
 * `_probe_a6b2_form` gate (set equality + bounds equality via parseStored).
 */

export type SettingFieldKind = "boolean" | "number" | "text" | "textarea" | "select";

export type SettingGroupId = "safe-mode" | "interstitial" | "traffic" | "bridge" | "rotator";

export type SettingFieldMeta = {
  readonly kind: SettingFieldKind;
  readonly label: string;
  readonly hint?: string;
  readonly group: SettingGroupId;
  readonly handledBy?: "safe-mode-card";
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly min?: number;
  readonly max?: number;
  readonly rows?: number;
  readonly htmlVerbatim?: boolean;
};

export const SETTING_GROUPS: readonly {
  readonly id: SettingGroupId;
  readonly title: string;
  readonly description: string;
}[] = [
  {
    id: "safe-mode",
    title: "Chế độ an toàn",
    description: "Trang thay thế toàn bộ lưu lượng công khai khi chế độ an toàn được bật.",
  },
  {
    id: "interstitial",
    title: "Trang chuyển tiếp",
    description: "Nội dung và thời gian của trang chuyển tiếp trước khi chuyển hướng.",
  },
  {
    id: "traffic",
    title: "Lưu lượng & chống lạm dụng",
    description: "Giới hạn tần suất theo IP và hạn chế lặp liên kết cho cùng một khách.",
  },
  {
    id: "bridge",
    title: "Cầu nối & chuyển hướng",
    description: "Thời hạn token, trang cảm ơn và URL dự phòng toàn cục.",
  },
  {
    id: "rotator",
    title: "Luân chuyển nền tảng",
    description: "Chính sách chọn nền tảng và định tuyến theo vị trí địa lý.",
  },
];

/**
 * Save order. The form saves dirty keys sequentially in this order so cfgver:counter and the
 * audit trail advance in the same order the registry declares. Kept in sync with SETTING_KEYS
 * by the gate (an explicit list, not object insertion order).
 */
export const SETTING_FORM_KEY_ORDER: readonly SettingKey[] = [
  "safe_mode_enabled",
  "safe_mode_html",
  "safe_mode_until",
  "thankyou_html",
  "interstitial_copy",
  "interstitial_delay_ms",
  "hidden_tab_timeout_s",
  "link_token_ttl_s",
  "ip_rate_limit_min",
  "ip_rate_limit_day",
  "visitor_dedup_size",
  "geo_routing_mode",
  "custom_ua_blocklist",
  "global_fallback_url",
  "platform_split_enabled",
];

export const SETTING_FORM_META: Readonly<Record<SettingKey, SettingFieldMeta>> = {
  // --- safe-mode ---------------------------------------------------------------
  safe_mode_enabled: {
    kind: "boolean",
    label: "Bật chế độ an toàn",
    hint: "Được điều khiển bằng thẻ Chế độ an toàn ở trên.",
    group: "safe-mode",
    handledBy: "safe-mode-card",
  },
  safe_mode_until: {
    kind: "number",
    label: "Hạn chế độ an toàn",
    hint: "Mốc thời gian tuyệt đối (Unix epoch giây). 0 = chỉ bật/tắt thủ công. Từ 0 đến 2000000000.",
    group: "safe-mode",
    handledBy: "safe-mode-card",
    min: 0,
    max: 2_000_000_000,
  },
  safe_mode_html: {
    kind: "textarea",
    label: "HTML trang chế độ an toàn",
    hint: "Nội dung được phục vụ nguyên văn dưới dạng HTML thô, không qua bộ lọc.",
    group: "safe-mode",
    rows: 10,
    htmlVerbatim: true,
  },

  // --- interstitial ------------------------------------------------------------
  interstitial_copy: {
    kind: "textarea",
    label: "Nội dung trang chuyển tiếp",
    hint: "Văn bản hiển thị trên trang chuyển tiếp trước khi chuyển hướng.",
    group: "interstitial",
    rows: 4,
  },
  interstitial_delay_ms: {
    kind: "number",
    label: "Độ trễ chuyển tiếp (ms)",
    hint: "Từ 0 đến 10000 mili-giây.",
    group: "interstitial",
    min: 0,
    max: 10_000,
  },
  hidden_tab_timeout_s: {
    kind: "number",
    label: "Thời gian chờ khi ẩn tab (giây)",
    hint: "Tạm dừng khi ẩn tab. Sau 1–300 giây theo cấu hình, khách cần bấm tiếp tục. Token hết hạn sẽ dẫn đến trang cảm ơn.",
    group: "interstitial",
    min: 1,
    max: 300,
  },

  // --- traffic -----------------------------------------------------------------
  ip_rate_limit_min: {
    kind: "number",
    label: "Giới hạn mỗi phút (theo IP)",
    hint: "Từ 1 đến 1000 lượt mỗi phút.",
    group: "traffic",
    min: 1,
    max: 1_000,
  },
  ip_rate_limit_day: {
    kind: "number",
    label: "Giới hạn mỗi ngày (theo IP)",
    hint: "Từ 1 đến 100000 lượt mỗi ngày.",
    group: "traffic",
    min: 1,
    max: 100_000,
  },
  visitor_dedup_size: {
    kind: "number",
    label: "Kích thước bộ khử trùng lặp",
    hint: "Ghi nhớ từ 1 đến 50 liên kết gần nhất của mỗi khách.",
    group: "traffic",
    min: 1,
    max: 50,
  },
  custom_ua_blocklist: {
    kind: "textarea",
    label: "Danh sách User-Agent bị chặn",
    hint: "Mỗi dòng một mẫu User-Agent. Tối đa 20000 ký tự.",
    group: "traffic",
    rows: 6,
  },

  // --- bridge ------------------------------------------------------------------
  link_token_ttl_s: {
    kind: "number",
    label: "Thời hạn token liên kết (giây)",
    hint: "Từ 30 đến 600 giây.",
    group: "bridge",
    min: 30,
    max: 600,
  },
  thankyou_html: {
    kind: "textarea",
    label: "HTML trang cảm ơn",
    hint: "Nội dung được phục vụ nguyên văn dưới dạng HTML thô, không qua bộ lọc.",
    group: "bridge",
    rows: 10,
    htmlVerbatim: true,
  },
  global_fallback_url: {
    kind: "text",
    label: "URL dự phòng toàn cục",
    hint: "Để trống nếu không dùng; nếu có phải là URL http(s) tuyệt đối.",
    group: "bridge",
  },

  // --- rotator -----------------------------------------------------------------
  geo_routing_mode: {
    kind: "select",
    label: "Chế độ định tuyến địa lý",
    hint: "Ưu tiên nội địa chọn đúng quốc gia trước, sau đó dùng liên kết chung. Bắt buộc nội địa chỉ nhận đúng quốc gia. Nếu không có liên kết phù hợp, dùng trang dự phòng.",
    group: "rotator",
    options: [
      { value: "OFF", label: "Tắt" },
      { value: "PREFER_LOCAL", label: "Ưu tiên nội địa" },
      { value: "STRICT_LOCAL", label: "Bắt buộc nội địa" },
    ],
  },
  platform_split_enabled: {
    kind: "boolean",
    label: "Bật chia tách nền tảng",
    hint: "Khi bật, chọn nền tảng trước rồi chọn liên kết. Khi tắt, chỉ dùng trọng số liên kết.",
    group: "rotator",
  },
};
