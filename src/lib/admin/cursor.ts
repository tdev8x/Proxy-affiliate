const MAX_CURSOR_LENGTH = 256;
const MAX_ID_LENGTH = 40;

export function encodeCursor(createdAt: Date, id: string): string {
  const payload = JSON.stringify({ c: createdAt.toISOString(), i: id });
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function decodeCursor(raw: string): { createdAt: Date; id: string } | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_CURSOR_LENGTH) {
    return null;
  }

  let json: string;
  try {
    json = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const candidate = parsed as { readonly c?: unknown; readonly i?: unknown };
  if (typeof candidate.c !== "string" || typeof candidate.i !== "string") {
    return null;
  }
  if (candidate.i.length === 0 || candidate.i.length > MAX_ID_LENGTH) {
    return null;
  }

  const createdAt = new Date(candidate.c);
  if (Number.isNaN(createdAt.getTime())) {
    return null;
  }

  return { createdAt, id: candidate.i };
}
