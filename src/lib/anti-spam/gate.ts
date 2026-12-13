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

/**
 * The request-context gate: the only async entry point of the anti-spam module.
 *
 * Everything the rest of the rotator needs to know about *who* is calling arrives here,
 * so later steps (header heuristics, rate limiting, geo routing) extend this function
 * instead of re-deriving it. It reads settings — therefore it is server-only — and it
 * never throws: settings outages and hostile headers both degrade to a value.
 */

export type RequestGateResult = {
  /** null means "no dedicated rejection"; storage/rate-limit steps decide the rest. */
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

  // Rules run in this fixed order and the first match decides the reason; later rules
  // are not consulted.
  //   1. empty user agent            -> BOT_UA
  //   2. blocklisted user agent      -> BOT_UA
  //   3. no Accept-Language AND no Sec-Fetch-Mode -> BOT_HEADERS
  if (userAgent.length === 0) {
    // Rule 1: no UA at all is an automated client, since real browsers always send one.
    // It is checked first so an empty UA is never governed by a substring match, and
    // rule 3 sits in this branch's else, which is what keeps it unreachable for an
    // empty user agent.
    reject = RejectReason.BOT_UA;
  } else {
    // Rule 2: the configured UA blocklist.
    try {
      const blocklist = parseUaBlocklist(await getSetting("custom_ua_blocklist"));
      if (matchesUaBlocklist(userAgent, blocklist)) {
        reject = RejectReason.BOT_UA;
      }
    } catch {
      // A settings outage (Redis, Postgres, env) must not reject or 500 the request;
      // the blocklist is an optimization over the UA rules, not a hard dependency.
      // Swallowed by design: reject stays null and the request is allowed.
    }

    // Rule 3: BOT_HEADERS fires only when BOTH browser-shaped signals are absent at
    // once. A browser always sends Accept-Language and, since ~2020, Fetch Metadata
    // (Sec-Fetch-Mode), while a script that only copies a browser UA string almost
    // never sends either. The rule is deliberately narrow because a false positive
    // silently drops a real, paid-for visitor click, so a single missing signal must
    // not reject. This is an improvement in signal quality, not a proof of humanity:
    // a client that spoofs both headers passes, and that gap is accepted.
    if (reject === null) {
      const acceptLanguageSeen = hasAcceptLanguage(headers);
      const fetchMetadataSeen = hasFetchMetadata(headers);
      if (!acceptLanguageSeen && !fetchMetadataSeen) {
        reject = RejectReason.BOT_HEADERS;
      }
    }
  }

  // Note the IP is reported, never judged: an absent or unparseable IP is not a reason
  // to reject on its own, because rate limiting needs a storage layer this step does
  // not have.

  return { reject, ip, ipKeyPart, country, userAgent };
}
