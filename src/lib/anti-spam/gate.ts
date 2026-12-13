import "server-only";

import { RejectReason } from "@prisma/client";

import {
  type HeaderSource,
  getClientIp,
  getCountry,
  getUserAgent,
  hasAcceptLanguage,
  hasFetchMetadata,
  ipRateLimitKeyPart,
  matchesUaBlocklist,
  parseUaBlocklist,
} from "@/lib/anti-spam/context";
import { getSetting } from "@/lib/settings/read";


export type RequestGateResult = {
  readonly reject: RejectReason | null;
  readonly ip: string;
  readonly ipKeyPart: string;
  readonly country: string;
  readonly userAgent: string;
};

export async function evaluateRequestGate(headers: HeaderSource): Promise<RequestGateResult> {
  const userAgent = getUserAgent(headers);
  const country = getCountry(headers);
  const { ip } = getClientIp(headers);
  const ipKeyPart = ipRateLimitKeyPart(ip);

  let reject: RejectReason | null = null;

  if (userAgent.length === 0) {
    reject = RejectReason.BOT_UA;
  } else {
    try {
      const blocklist = parseUaBlocklist(await getSetting("custom_ua_blocklist"));
      if (matchesUaBlocklist(userAgent, blocklist)) {
        reject = RejectReason.BOT_UA;
      }
    } catch {
    }

    if (reject === null) {
      const acceptLanguageSeen = hasAcceptLanguage(headers);
      const fetchMetadataSeen = hasFetchMetadata(headers);
      if (!acceptLanguageSeen && !fetchMetadataSeen) {
        reject = RejectReason.BOT_HEADERS;
      }
    }
  }


  return { reject, ip, ipKeyPart, country, userAgent };
}
