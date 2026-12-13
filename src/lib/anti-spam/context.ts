// Pure request-context derivation for the anti-spam layer.
//
// No Prisma, no Redis, no IO, no environment access: every function below is a total
// function over its arguments. Malformed input produces a sentinel ("", "none", false)
// and never a throw, because a hostile header must turn into a reject reason upstream,
// not into a 500 on the request path.

import {
  HEADER_ACCEPT_LANGUAGE,
  HEADER_CF_CONNECTING_IP,
  HEADER_CF_IPCOUNTRY,
  HEADER_SEC_FETCH_MODE,
  HEADER_USER_AGENT,
  HEADER_X_FORWARDED_FOR,
} from "@/lib/config/constants";

/**
 * Structural view of an incoming header bag. Next.js `ReadonlyHeaders` and the Web
 * `Headers` object both satisfy it, and a plain object is enough in a probe.
 */
export type HeaderSource = {
  get(name: string): string | null | undefined;
};

export type IpSource = "cf" | "xff" | "none";

export type ClientIp = {
  readonly ip: string;
  readonly source: IpSource;
};

function readHeader(headers: HeaderSource, name: string): string {
  try {
    const value = headers.get(name);
    return typeof value === "string" ? value : "";
  } catch {
    // A junk header bag degrades to "header absent" rather than failing the request.
    return "";
  }
}

const IPV4_OCTET = /^(?:0|[1-9][0-9]{0,2})$/;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/i;
const IP_WHITESPACE = /\s/;
// Hex digits, dots and colons only: this single check is what rejects bracketed
// literals ([::1]), CIDR netmasks (a/24), zone indexes (%eth0), ports ("1.2.3.4:80"),
// userinfo and any other decoration before the structural parse even starts.
const IP_CHARSET = /^[0-9a-fA-F:.]+$/;
// Two ASCII letters, or the literal Tor code "T1" in either case. One test over the raw
// spelling; see getCountry for why the raw value (not the uppercased one) is tested.
const COUNTRY_CODE = /^(?:[A-Za-z]{2}|[Tt]1)$/;

function isIpv4Octet(octet: string): boolean {
  // Leading zeros are rejected: "010" is ambiguous between decimal and octal, and two
  // spellings of one address must not produce two rate-limit buckets.
  if (!IPV4_OCTET.test(octet)) {
    return false;
  }
  return Number.parseInt(octet, 10) <= 255;
}

function isValidIpv4(value: string): boolean {
  const octets = value.split(".");
  if (octets.length !== 4) {
    return false;
  }
  return octets.every(isIpv4Octet);
}

/** Turns a validated IPv4 tail ("203.0.113.7") into the two hextets it occupies in IPv6. */
function embeddedIpv4Groups(value: string): string | null {
  const octets = value.split(".");
  if (octets.length !== 4) {
    return null;
  }

  const parsed: number[] = [];
  for (const octet of octets) {
    if (!isIpv4Octet(octet)) {
      return null;
    }
    parsed.push(Number.parseInt(octet, 10));
  }

  const [a = 0, b = 0, c = 0, d = 0] = parsed;
  return `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

/**
 * Validates an IPv6 literal and returns its eight hextets, lowercased with leading
 * zeros stripped so that every spelling of one address maps to one array. Returns null
 * for anything that is not a complete 128-bit address, so validity and normalization
 * can never disagree.
 */
function ipv6Groups(raw: string): string[] | null {
  let value = raw.toLowerCase();

  // RFC 4291 embedded IPv4 tail: "::ffff:203.0.113.7" is two hextets plus six.
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    if (lastColon < 0) {
      return null;
    }
    const embedded = embeddedIpv4Groups(value.slice(lastColon + 1));
    if (embedded === null) {
      return null;
    }
    value = `${value.slice(0, lastColon + 1)}${embedded}`;
  }

  const doubleIndex = value.indexOf("::");
  let groups: string[];
  if (doubleIndex < 0) {
    groups = value.split(":");
  } else {
    // A second "::" is always invalid, and ":::" reaches here as two overlapping runs.
    if (value.indexOf("::", doubleIndex + 1) >= 0) {
      return null;
    }
    const left = value.slice(0, doubleIndex);
    const right = value.slice(doubleIndex + 2);
    const leftGroups: string[] = left === "" ? [] : left.split(":");
    const rightGroups: string[] = right === "" ? [] : right.split(":");
    const missing = 8 - leftGroups.length - rightGroups.length;
    // "::" must stand for at least one zero group, otherwise the address is overfull.
    if (missing < 1) {
      return null;
    }
    groups = [...leftGroups, ...Array.from({ length: missing }, () => "0"), ...rightGroups];
  }

  if (groups.length !== 8) {
    return null;
  }

  const normalized: string[] = [];
  for (const group of groups) {
    if (!IPV6_GROUP.test(group)) {
      return null;
    }
    normalized.push(Number.parseInt(group, 16).toString(16));
  }
  return normalized;
}

/**
 * True only for a bare IPv4 or IPv6 address. Ports, netmasks, zone indexes, brackets
 * and any whitespace are rejected, and the empty string is never an address.
 */
export function isValidIp(raw: string): boolean {
  if (typeof raw !== "string" || raw.length === 0) {
    return false;
  }
  if (IP_WHITESPACE.test(raw)) {
    return false;
  }
  if (!IP_CHARSET.test(raw)) {
    return false;
  }
  if (raw.includes(":")) {
    return ipv6Groups(raw) !== null;
  }
  return isValidIpv4(raw);
}

/**
 * Resolves the client IP from the headers, with Cloudflare as the authority.
 *
 * Cloudflare is the only edge in production, so CF's connecting-IP header is set by the
 * edge itself and cannot be influenced by the client: it wins whenever it parses.
 */
export function getClientIp(headers: HeaderSource): ClientIp {
  const connectingIp = readHeader(headers, HEADER_CF_CONNECTING_IP);
  if (isValidIp(connectingIp)) {
    return { ip: connectingIp, source: "cf" };
  }

  // An unparseable CF connecting-IP header is a reason to distrust that header, not to
  // abort the request, so it falls through to the forwarded-for branch instead of
  // failing closed.
  //
  // The forwarded-for header is a chain and proxies append to it, so the left-most
  // entry is the original client. That is a HEURISTIC, not a fact: any client can send
  // a forged chain with an arbitrary left-most entry, and it is only trustworthy when
  // the hops in front of the app are known and strip it. This branch exists for local
  // dev and for self-hosting behind a trusted reverse proxy; it is never preferred over
  // CF, and nothing about rate limiting may treat a forwarded-for ip as authoritative.
  const forwardedFor = readHeader(headers, HEADER_X_FORWARDED_FOR);
  if (forwardedFor.length > 0) {
    const [firstHop] = forwardedFor.split(",");
    const candidate = (firstHop ?? "").trim();
    if (isValidIp(candidate)) {
      return { ip: candidate, source: "xff" };
    }
  }

  // Never null and never a throw: "none" tells the caller no identity was derivable.
  return { ip: "", source: "none" };
}

/**
 * Stable identity fragment for composing rate-limit keys, namespaced by address family so
 * no IPv6 spelling can ever land in a bucket that belongs to a different identity. Every
 * non-empty key carries exactly one of two prefixes:
 *
 * - "v4:" for plain IPv4 and for the three translator ranges that embed an IPv4 client
 *   (IPv4-mapped ::ffff:0:0/96, SIIT ::ffff:0:0:0/96, NAT64 well-known 64:ff9b::/96).
 *   These three ranges share the v4 namespace deliberately: each is an IPv4 client as
 *   seen through a different edge translator, so the same dotted-quad must receive one
 *   counter, not three. A mapped 1.2.3.4 and a NAT64 1.2.3.4 therefore share one counter.
 * - "v6:" for every other IPv6 address, i.e. the /64 network prefix (first four hextets).
 *
 * The namespaces are structural, not a list of ranges to enumerate: a translator range
 * that is missed simply stays in "v6:" and remains safe, because a v6 key can never equal
 * a v4 key.
 *
 * Cases:
 * - Plain IPv4 -> "v4:" + the address untouched ("203.0.113.7" -> "v4:203.0.113.7").
 * - The three decoder ranges, grouped as one -> "v4:" + the embedded dotted-quad built
 *   from hextets 6 and 7 (high byte first, no leading zeros). Only these three ranges
 *   are decoded; every other IPv6 address keeps its /64 prefix.
 * - All other IPv6 -> "v6:" + h0:h1:h2:h3. This explicitly includes ranges that carry an
 *   embedded IPv4 at a different position (deprecated ::/96 compat ::1.2.3.4, local-use
 *   /48 64:ff9b:1::...), which are NOT decoded -- accepted residual debt: the local-use
 *   /48 narrows its clients to a /64, the same protection applied to all native IPv6
 *   clients.
 * - Invalid input -> "" (no rate-limit identity; the caller decides).
 *
 * Trap -- global-unicast prohibition: no global unicast address may ever be decoded.
 * 2001:db8::1.2.3.4 must return "v6:2001:db8:0:0", NEVER "v4:1.2.3.4". A subscriber who
 * controls a native IPv6 /64 can mint unlimited addresses in it for free; decoding a tail
 * that happens to look like IPv4 would let them mint unlimited rate-limit identities and
 * defeat the /64 aggregation this module exists to provide. Decode only the three listed
 * translator ranges, never anything else.
 */
export function ipRateLimitKeyPart(ip: string): string {
  if (!isValidIp(ip)) {
    return "";
  }
  if (!ip.includes(":")) {
    return `v4:${ip}`;
  }

  const groups = ipv6Groups(ip);
  if (groups === null) {
    return "";
  }

  // IPv4-mapped ::ffff:0:0/96: h0..h4 all "0" and h5 === "ffff".
  if (
    groups[0] === "0" &&
    groups[1] === "0" &&
    groups[2] === "0" &&
    groups[3] === "0" &&
    groups[4] === "0" &&
    groups[5] === "ffff"
  ) {
    return `v4:${ipv4TailFromGroups(groups)}`;
  }

  // IPv4-translated / SIIT ::ffff:0:0:0/96: h0..h3 all "0", h4 === "ffff", h5 === "0".
  if (
    groups[0] === "0" &&
    groups[1] === "0" &&
    groups[2] === "0" &&
    groups[3] === "0" &&
    groups[4] === "ffff" &&
    groups[5] === "0"
  ) {
    return `v4:${ipv4TailFromGroups(groups)}`;
  }

  // NAT64 well-known 64:ff9b::/96: h0 === "64", h1 === "ff9b", h2..h5 all "0".
  if (
    groups[0] === "64" &&
    groups[1] === "ff9b" &&
    groups[2] === "0" &&
    groups[3] === "0" &&
    groups[4] === "0" &&
    groups[5] === "0"
  ) {
    return `v4:${ipv4TailFromGroups(groups)}`;
  }

  // All other IPv6: /64 network prefix, namespaced v6. Includes deprecated ::/96 compat
  // and local-use /48 ranges that carry an embedded IPv4 at a different position; these
  // are deliberately not decoded (see accepted debt above).
  return `v6:${groups.slice(0, 4).join(":")}`;
}

/**
 * Builds the dotted-quad IPv4 tail embedded in hextets 6 and 7 of a normalized IPv6
 * address, high byte first, with no leading zeros. Used by all three decoder branches
 * (IPv4-mapped, SIIT, NAT64 well-known) so every range that represents an IPv4 client
 * through an edge translator produces an identical dotted-quad for the same client.
 */
function ipv4TailFromGroups(groups: string[]): string {
  const high = Number.parseInt(groups[6] ?? "0", 16);
  const low = Number.parseInt(groups[7] ?? "0", 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/**
 * Reads the Cloudflare client-country header. Returns "" when the header is missing or
 * malformed; otherwise returns the code uppercased, with exactly one exception shape.
 *
 * Accepted inputs (after trimming) and their results:
 * - Two ASCII letters, e.g. "us" -> "US" and "XX" (unknown) -> "XX".
 * - The literal Tor code "T1" in either case, "T1" or "t1", both -> "T1". "T1" is not
 *   an ISO 3166-1 alpha-2 code but Cloudflare sends it as a structurally valid one, and
 *   "tor origin" must stay distinguishable from "no country header".
 * - Anything else -> "".
 *
 * A country code carrying a digit other than T1 is rejected: no such ISO 3166-1
 * alpha-2 code exists, and accepting arbitrary alphanumerics would let any value
 * through. Routing on a malformed code is the caller's policy to decide, not a parsing
 * decision to make here; this function only reports what the header structurally was.
 *
 * The test runs on the RAW trimmed value, before uppercasing, because some non-ASCII
 * characters uppercase into multiple ASCII characters (e.g. "ﬀ" -> "FF") and would
 * otherwise be smuggled past a length test applied to the uppercased form.
 */
export function getCountry(headers: HeaderSource): string {
  const value = readHeader(headers, HEADER_CF_IPCOUNTRY).trim();
  if (!COUNTRY_CODE.test(value)) {
    return "";
  }
  return value.toUpperCase();
}

/**
 * Parses the `custom_ua_blocklist` setting: comma-separated, trimmed, lowercased,
 * empties dropped, duplicates removed (first occurrence wins, so order stays stable).
 */
export function parseUaBlocklist(raw: string): readonly string[] {
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }

  const unique = new Set<string>();
  for (const entry of raw.split(",")) {
    const normalized = entry.trim().toLowerCase();
    if (normalized.length > 0) {
      unique.add(normalized);
    }
  }
  return Array.from(unique);
}

/**
 * Case-insensitive substring match of any blocklist entry against the user agent.
 *
 * Normalization is the caller's job: this function trusts an already-parsed array and
 * never parses a raw string itself, so there is a single source of truth for "is this
 * already normalized". parseUaBlocklist is the only entry point that turns the raw
 * `custom_ua_blocklist` setting into an array; pass its result here.
 *
 * An empty user agent deliberately returns false even when the blocklist is non-empty:
 * a missing UA is governed by the dedicated BOT_UA rule in the gate, so the blocklist
 * stays a pure "what does this UA claim to be" check and does not quietly become a
 * second, overlapping reason to reject. Substring (not equality) matching is what makes
 * entries like "curl" cover "curl/7.68".
 */
export function matchesUaBlocklist(userAgent: string, blocklist: readonly string[]): boolean {
  const candidate = userAgent.trim().toLowerCase();
  if (candidate.length === 0) {
    return false;
  }

  for (const entry of blocklist) {
    const needle = entry.trim().toLowerCase();
    if (needle.length > 0 && candidate.includes(needle)) {
      return true;
    }
  }
  return false;
}

/** The client's UA string verbatim, trimmed; "" when the client sent none. */
export function getUserAgent(headers: HeaderSource): string {
  return readHeader(headers, HEADER_USER_AGENT).trim();
}

/**
 * True when the request carries a non-blank Accept-Language header. Shape only: the
 * value is not parsed or validated, only its presence is reported.
 */
export function hasAcceptLanguage(headers: HeaderSource): boolean {
  return readHeader(headers, HEADER_ACCEPT_LANGUAGE).trim().length > 0;
}

/**
 * True when the request carries a non-blank Sec-Fetch-Mode header (Fetch Metadata,
 * shipped by browsers since ~2020). Kept separate from hasAcceptLanguage so the caller
 * can report which signal was seen rather than a single combined verdict.
 */
export function hasFetchMetadata(headers: HeaderSource): boolean {
  return readHeader(headers, HEADER_SEC_FETCH_MODE).trim().length > 0;
}
