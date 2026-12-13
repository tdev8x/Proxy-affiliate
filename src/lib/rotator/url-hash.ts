import { createHash } from "node:crypto";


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
