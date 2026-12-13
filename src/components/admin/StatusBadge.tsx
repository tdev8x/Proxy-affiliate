"use client";

import { Badge } from "@/components/ui/Badge";

export type ClickStage = "REQUEST" | "LANDING_VIEW" | "REDIRECT";

export const STAGE_LABELS: Record<ClickStage, string> = {
  REQUEST: "Yêu cầu",
  LANDING_VIEW: "Nhận liên kết",
  REDIRECT: "Chuyển hướng",
};

export type RejectReason =
  | "NONE"
  | "BOT_UA"
  | "BOT_HEADERS"
  | "RATE_LIMIT"
  | "NO_CAMPAIGN"
  | "OUT_OF_WINDOW"
  | "INVALID_TOKEN"
  | "NO_LINK_AVAILABLE"
  | "ALREADY_CLAIMED"
  | "SAFE_MODE"
  | "IP_FLOOD"
  | "GEO_BLOCK";

export const REJECT_REASON_LABELS: Record<RejectReason, string> = {
  NONE: "Không",
  BOT_UA: "Bot (User-Agent)",
  BOT_HEADERS: "Bot (headers)",
  RATE_LIMIT: "Vượt giới hạn",
  NO_CAMPAIGN: "Không có chiến dịch",
  OUT_OF_WINDOW: "Ngoài khung giờ",
  INVALID_TOKEN: "Token không hợp lệ",
  NO_LINK_AVAILABLE: "Không còn link",
  ALREADY_CLAIMED: "Đã được nhận",
  SAFE_MODE: "Chế độ an toàn",
  IP_FLOOD: "Lụt IP",
  GEO_BLOCK: "Chặn khu vực",
};

export interface StatusBadgeProps {
  readonly isValid: boolean;
  readonly stage: ClickStage;
  readonly rejectReason: RejectReason;
}

/** Maps the three ClickLog status axes to Badge variants and Vietnamese labels. */
export function StatusBadge({ isValid, stage, rejectReason }: StatusBadgeProps) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge variant={isValid ? "ok" : "danger"}>{isValid ? "Hợp lệ" : "Bị từ chối"}</Badge>
      <Badge variant="neutral">{STAGE_LABELS[stage]}</Badge>
      {rejectReason !== "NONE" && <Badge variant="danger">{REJECT_REASON_LABELS[rejectReason]}</Badge>}
    </span>
  );
}
