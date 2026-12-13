import {
  HEADER_ACCEPT_LANGUAGE,
  HEADER_CF_CONNECTING_IP,
  HEADER_CF_IPCOUNTRY,
  HEADER_SEC_FETCH_MODE,
  HEADER_USER_AGENT,
  HEADER_X_FORWARDED_FOR,
} from "@/lib/config/constants";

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
    return "";
  }
}

const IPV4_OCTET = /^(?:0|[1-9][0-9]{0,2})$/;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/i;
const IP_WHITESPACE = /\s/;
const IP_CHARSET = /^[0-9a-fA-F:.]+$/;
const COUNTRY_CODE = /^(?:[A-Za-z]{2}|[Tt]1)$/;

function isIpv4Octet(octet: string): boolean {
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

function ipv6Groups(raw: string): string[] | null {
  let value = raw.toLowerCase();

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
    if (value.indexOf("::", doubleIndex + 1) >= 0) {
      return null;
    }
    const left = value.slice(0, doubleIndex);
    const right = value.slice(doubleIndex + 2);
    const leftGroups: string[] = left === "" ? [] : left.split(":");
    const rightGroups: string[] = right === "" ? [] : right.split(":");
    const missing = 8 - leftGroups.length - rightGroups.length;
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

export function getClientIp(headers: HeaderSource): ClientIp {
  const connectingIp = readHeader(headers, HEADER_CF_CONNECTING_IP);
  if (isValidIp(connectingIp)) {
    return { ip: connectingIp, source: "cf" };
  }

  const forwardedFor = readHeader(headers, HEADER_X_FORWARDED_FOR);
  if (forwardedFor.length > 0) {
    const [firstHop] = forwardedFor.split(",");
    const candidate = (firstHop ?? "").trim();
    if (isValidIp(candidate)) {
      return { ip: candidate, source: "xff" };
    }
  }

  return { ip: "", source: "none" };
}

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

  return `v6:${groups.slice(0, 4).join(":")}`;
}

function ipv4TailFromGroups(groups: string[]): string {
  const high = Number.parseInt(groups[6] ?? "0", 16);
  const low = Number.parseInt(groups[7] ?? "0", 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

export function getCountry(headers: HeaderSource): string {
  const value = readHeader(headers, HEADER_CF_IPCOUNTRY).trim();
  if (!COUNTRY_CODE.test(value)) {
    return "";
  }
  return value.toUpperCase();
}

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

export function getUserAgent(headers: HeaderSource): string {
  return readHeader(headers, HEADER_USER_AGENT).trim();
}

export function hasAcceptLanguage(headers: HeaderSource): boolean {
  return readHeader(headers, HEADER_ACCEPT_LANGUAGE).trim().length > 0;
}

export function hasFetchMetadata(headers: HeaderSource): boolean {
  return readHeader(headers, HEADER_SEC_FETCH_MODE).trim().length > 0;
}
