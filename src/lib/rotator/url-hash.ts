import { createHash } from "node:crypto";

/**
 * The ONLY place allowed to produce a value for `AffiliateLink.urlHash`:
 * the seed, the admin CRUD layer and the rotator must all call `hashDestinationUrl`.
 *
 * It is also the single gate that enforces the destination scheme: anything that is not
 * exactly http: or https: throws, so a javascript:/data:/file:/vbscript:/blob: URL can
 * never be hashed here and can never be served by the rotator.
 */

const DEFAULT_PORTS: Readonly<Record<string, string>> = {
  "http:": "80",
  "https:": "443",
};

export class InvalidDestinationUrlError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "InvalidDestinationUrlError";
  }
}

function describe(raw: string): string {
  return raw.length > 200 ? `${raw.slice(0, 200)}...` : raw;
}

export function canonicalizeUrl(raw: string): string {
  if (typeof raw !== "string") {
    throw new InvalidDestinationUrlError("Destination URL must be a string.");
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new InvalidDestinationUrlError("Destination URL must not be empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InvalidDestinationUrlError(
      `Destination URL is not a valid absolute URL: ${describe(trimmed)}`,
    );
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();

  // Scheme allowlist. new URL() normalises the case of the protocol, so HTTPS:// arrives
  // here as "https:" and passes; the raw input is never compared. This is a gate on the
  // canonical form, and it lives here so urlHash and the served URL share one chokepoint.
  if (protocol !== "http:" && protocol !== "https:") {
    throw new InvalidDestinationUrlError(
      `Destination URL scheme must be http or https: ${describe(trimmed)}`,
    );
  }

  const defaultPort = DEFAULT_PORTS[protocol];
  const port = parsed.port;
  const authority =
    port.length > 0 && port !== defaultPort ? `${hostname}:${port}` : hostname;

  const pathname = parsed.pathname === "/" ? "" : parsed.pathname;

  return `${protocol}//${authority}${pathname}${parsed.search}${parsed.hash}`;
}

export function hashDestinationUrl(raw: string): string {
  return createHash("sha256").update(canonicalizeUrl(raw), "utf8").digest("hex");
}

/** True only for an absolute http(s) URL. Serve-time guard for DB columns. */
export function isServedUrl(raw: string | null): boolean {
  if (raw === null || raw.trim().length === 0) {
    return false;
  }
  try {
    canonicalizeUrl(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * The ONLY serve-time integrity check for D35: an affiliate link is eligible only while its
 * stored `urlHash` still equals `hashDestinationUrl(destinationUrl)`. A false link is
 * ineligible (treated like a missing campaign/link — an operator fault that falls through the
 * fallback chain), never an error. This NEVER throws: a tampered non-http(s) destinationUrl
 * makes the hash computation throw, which must surface as `false`, not as a 500.
 */
export function isUrlHashIntact(link: {
  readonly destinationUrl: string;
  readonly urlHash: string;
}): boolean {
  try {
    return hashDestinationUrl(link.destinationUrl) === link.urlHash;
  } catch {
    return false;
  }
}
