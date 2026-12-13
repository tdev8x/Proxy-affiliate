// A4a gate — validated Campaign contract (parseCampaignInput) + mutation layer (create /
// update / setCampaignActive) + audit trail, proven headlessly.
//
// Exactly 16 checks (A1–A7 pure, no DB; A8–A16 real DB). Prints TOTAL=<n> FAILURES=<n> as
// the LAST line; EXIT != 0 ⇔ FAILURES > 0. Cleans every row it creates in finally so the
// suite's residue stays at zero.
//
// Run: npx tsx --conditions=react-server log/_probe_a4_campaigns.ts

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { parseCampaignInput, type CampaignInput } from "@/lib/admin/campaign-schema";
import { resolveActor, UNRESOLVED_ACTOR_EMAIL } from "@/lib/admin/actor";
import {
  createCampaign,
  listCampaigns,
  setCampaignActive,
  updateCampaign,
  CAMPAIGN_ROW_KEYS,
  type CampaignActor,
} from "@/lib/admin/campaigns";
import { cleanupProbeCampaign, ensureProbeCampaign } from "./_probe_support";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const SLUG_PATTERN_64 = "a".repeat(64);
const SLUG_PATTERN_65 = "a".repeat(65);
const NAME_200 = "x".repeat(200);
const NAME_201 = "x".repeat(201);
const START = new Date("2026-01-10T00:00:00Z");
const END = new Date("2026-01-20T00:00:00Z");

const ACTOR: CampaignActor = { actorId: "probe-a4a-actor", actorEmail: "probe-a4a@aff.local" };

let failures = 0;
let total = 0;

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slug: "demo",
    name: "Demo Campaign",
    timezone: "UTC",
    startAt: null,
    endAt: null,
    fallbackUrl: null,
    preferredTags: [],
    isActive: true,
    ...overrides,
  } as Record<string, unknown>;
}

function fieldsEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A Json cell reads back as JS null for both SQL NULL and JSON null; treat only objects as objects. */
function asObj(json: unknown): Record<string, unknown> | null {
  return typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
}

function errOf(result: { ok: false; errors: Readonly<Record<string, string>> }, key: string): string {
  const value = result.errors[key];
  return value === undefined ? "-" : value;
}

type EditableRow = {
  slug: string;
  name: string;
  timezone: string;
  startAt: Date | null;
  endAt: Date | null;
  fallbackUrl: string | null;
  preferredTags: string[];
  isActive: boolean;
};

/** Serialized form of the editable fields (instants as ms) for byte-identity comparison. */
type EditableSnapshot = {
  slug: string;
  name: string;
  timezone: string;
  startAt: number | null;
  endAt: number | null;
  fallbackUrl: string | null;
  preferredTags: string[];
  isActive: boolean;
};

function rowEditable(row: EditableRow | null): EditableSnapshot | null {
  if (row === null) return null;
  return {
    slug: row.slug,
    name: row.name,
    timezone: row.timezone,
    startAt: row.startAt === null ? null : row.startAt.getTime(),
    endAt: row.endAt === null ? null : row.endAt.getTime(),
    fallbackUrl: row.fallbackUrl,
    preferredTags: row.preferredTags,
    isActive: row.isActive,
  };
}

function recentAudit(
  prisma: ReturnType<typeof getPrisma>,
  entityId: string,
  action: string,
) {
  return prisma.adminAuditLog.findFirst({
    where: { entityId, action },
    orderBy: { createdAt: "desc" },
  });
}

// ================================================================== A1–A7: pure (no DB)

// (A1) slug accepts demo, a, a-b-c, 64-char valid — all parse.
{
  const slugs = ["demo", "a", "a-b-c", SLUG_PATTERN_64, "probe-1"];
  const results = slugs.map((slug) => parseCampaignInput(validRaw({ slug })));
  const ok = results.every((r) => r.ok === true);
  record(
    ok,
    "(A1) slug accepts valid values (5/5 parse)",
    `slugs=${slugs.join(",")} results=${results.map((r) => (r.ok ? "ok" : `fail(${JSON.stringify(r.errors)})`)).join(";")}`,
  );
}

// (A2) slug rejects uppercase / underscore / dot / space / empty / 65 chars — errors.slug each.
{
  const slugs = ["Demo", "de_mo", "de.mo", "de mo", "", SLUG_PATTERN_65];
  const results = slugs.map((slug) => parseCampaignInput(validRaw({ slug })));
  const ok = results.every((r) => r.ok === false && Object.prototype.hasOwnProperty.call(r.errors, "slug"));
  record(
    ok,
    "(A2) slug rejects invalid values (6/6 errors.slug)",
    `slugs=${JSON.stringify(slugs)} results=${results.map((r) => (r.ok ? "ok" : `slugErr=${errOf(r, "slug")}`)).join(";")}`,
  );
}

// (A3) name trims; rejects empty and 201 chars.
{
  const trimmed = parseCampaignInput(validRaw({ name: "  Hello  " }));
  const empty = parseCampaignInput(validRaw({ name: "   " }));
  const tooLong = parseCampaignInput(validRaw({ name: NAME_201 }));
  const atLimit = parseCampaignInput(validRaw({ name: NAME_200 }));
  const ok =
    trimmed.ok === true && trimmed.value.name === "Hello" &&
    empty.ok === false && Object.prototype.hasOwnProperty.call(empty.errors, "name") &&
    tooLong.ok === false && Object.prototype.hasOwnProperty.call(tooLong.errors, "name") &&
    atLimit.ok === true;
  record(
    ok,
    "(A3) name trims and bounds (trim ok / empty / 201 / 200)",
    `trimmedName=${JSON.stringify(trimmed.ok ? trimmed.value.name : "-")} empty=${empty.ok ? "ok" : errOf(empty, "name")} tooLong=${tooLong.ok ? "ok" : errOf(tooLong, "name")} atLimit=${atLimit.ok ? "ok" : "-"} `,
  );
}

// (A4) timezone accepts Asia/Ho_Chi_Minh, UTC; rejects Mars/Phobos, "".
{
  const good = parseCampaignInput(validRaw({ timezone: "Asia/Ho_Chi_Minh" }));
  const utc = parseCampaignInput(validRaw({ timezone: "UTC" }));
  const bad = parseCampaignInput(validRaw({ timezone: "Mars/Phobos" }));
  const blank = parseCampaignInput(validRaw({ timezone: "" }));
  const ok =
    good.ok === true && utc.ok === true && good.value.timezone === "Asia/Ho_Chi_Minh" && utc.value.timezone === "UTC" &&
    bad.ok === false && Object.prototype.hasOwnProperty.call(bad.errors, "timezone") &&
    blank.ok === false && Object.prototype.hasOwnProperty.call(blank.errors, "timezone");
  record(
    ok,
    "(A4) timezone IANA validation",
    `hoChiMinh=${good.ok ? good.value.timezone : "fail"} utc=${utc.ok ? utc.value.timezone : "fail"} mars=${bad.ok ? "ok" : `err=${errOf(bad, "timezone")}`} blank=${blank.ok ? "ok" : `err=${errOf(blank, "timezone")}`}`,
  );
}

// (A5) window: start<end ok; equal rejected; start only ok; end only ok; both null ok.
{
  const inWindow = parseCampaignInput(validRaw({ startAt: START, endAt: END }));
  const equal = parseCampaignInput(validRaw({ startAt: START, endAt: new Date(START.getTime()) }));
  const startOnly = parseCampaignInput(validRaw({ startAt: START, endAt: null }));
  const endOnly = parseCampaignInput(validRaw({ startAt: null, endAt: END }));
  const bothNull = parseCampaignInput(validRaw({ startAt: null, endAt: null }));
  const ok =
    inWindow.ok === true &&
    equal.ok === false && Object.prototype.hasOwnProperty.call(equal.errors, "window") &&
    startOnly.ok === true && endOnly.ok === true && bothNull.ok === true;
  record(
    ok,
    "(A5) scheduling window",
    `inWindow=${inWindow.ok ? "ok" : `err=${JSON.stringify(inWindow.errors)}`} equal=${equal.ok ? "ok" : `err=${JSON.stringify(equal.errors)}`} startOnly=${startOnly.ok ? "ok" : "-"} endOnly=${endOnly.ok ? "ok" : "-"} bothNull=${bothNull.ok ? "ok" : "-"}`,
  );
}

// (A6) fallbackUrl: null → null; https ok; javascript://evil//relative rejected.
{
  const nulled = parseCampaignInput(validRaw({ fallbackUrl: null }));
  const https = parseCampaignInput(validRaw({ fallbackUrl: "https://x.test/a" }));
  const js = parseCampaignInput(validRaw({ fallbackUrl: "javascript:alert(1)" }));
  const protoRelative = parseCampaignInput(validRaw({ fallbackUrl: "//evil.test" }));
  const relative = parseCampaignInput(validRaw({ fallbackUrl: "/rel" }));
  const ok =
    nulled.ok === true && nulled.value.fallbackUrl === null &&
    https.ok === true && https.value.fallbackUrl === "https://x.test/a" &&
    js.ok === false && Object.prototype.hasOwnProperty.call(js.errors, "fallbackUrl") &&
    protoRelative.ok === false && Object.prototype.hasOwnProperty.call(protoRelative.errors, "fallbackUrl") &&
    relative.ok === false && Object.prototype.hasOwnProperty.call(relative.errors, "fallbackUrl");
  record(
    ok,
    "(A6) fallbackUrl validation",
    `nulled=${nulled.ok ? String(nulled.value.fallbackUrl) : "fail"} https=${https.ok ? https.value.fallbackUrl : "fail"} js=${js.ok ? "ok" : "err"} protoRelative=${protoRelative.ok ? "ok" : "err"} relative=${relative.ok ? "ok" : "err"}`,
  );
}

// (A7) preferredTags: string/array, trim, drop empties, dedupe, 32 cap, no commas.
{
  const fromString = parseCampaignInput(validRaw({ preferredTags: " a, ,b,a " }));
  const fromArray = parseCampaignInput(validRaw({ preferredTags: ["b", "a", "b"] }));
  const tooMany = parseCampaignInput(validRaw({ preferredTags: Array.from({ length: 33 }, (_, i) => `t${i}`) }));
  const commaTag = parseCampaignInput(validRaw({ preferredTags: ["a,b"] }));
  const ok =
    fromString.ok === true && fieldsEqual(fromString.value.preferredTags, ["a", "b"]) &&
    fromArray.ok === true && fieldsEqual(fromArray.value.preferredTags, ["b", "a"]) &&
    tooMany.ok === false && Object.prototype.hasOwnProperty.call(tooMany.errors, "preferredTags") &&
    commaTag.ok === false && Object.prototype.hasOwnProperty.call(commaTag.errors, "preferredTags");
  record(
    ok,
    "(A7) preferredTags normalization",
    `string=${JSON.stringify(fromString.ok ? fromString.value.preferredTags : "fail")} array=${JSON.stringify(fromArray.ok ? fromArray.value.preferredTags : "fail")} tooMany=${tooMany.ok ? "ok" : "err"} commaTag=${commaTag.ok ? "ok" : "err"}`,
  );
}

// ================================================================== A8–A14: real DB

async function main(): Promise<void> {
  const prisma = getPrisma();
  const preCampaigns = await prisma.campaign.count();
  const preAudit = await prisma.adminAuditLog.count();
  const preAdmins = await prisma.adminUser.count();

  const createdIds: string[] = [];

  // (A8) createCampaign writes the row and one audit row: action=campaign.create, before=null, after non-null.
  {
    let a8ok = false;
    let a8m = "";
    try {
      const created = await createCampaign(
        ACTOR,
        validRaw({ slug: "probe-a4a-create", name: "Create Me" }) as unknown as CampaignInput,
      );
      if (!created.ok) throw new Error(`create returned ${JSON.stringify(created)}`);
      createdIds.push(created.id);
      const audit = await recentAudit(prisma, created.id, "campaign.create");
      const afterObj = asObj(audit?.afterJson);
      a8ok =
        audit !== null &&
        audit.beforeJson === null &&
        afterObj !== null &&
        afterObj.name === "Create Me";
      a8m = `id=${created.id} audit=${audit === null ? "none" : `action=${audit.action} before=${JSON.stringify(audit.beforeJson)} after=${JSON.stringify(audit.afterJson)}`}`;
    } catch (error) {
      a8m = `threw: ${errMsg(error)}`;
    }
    record(
      a8ok,
      "(A8) createCampaign writes row + audit (action=campaign.create, before=null, after non-null)",
      a8m,
    );
  }

  const createId: string = createdIds[0] as string;

  // (A9) updateCampaign writes before and after non-null, after.name equals the new name.
  {
    let a9ok = false;
    let a9m = "";
    try {
      const updated = await updateCampaign(
        ACTOR,
        createId,
        validRaw({ slug: "probe-a4a-create", name: "Updated Campaign" }) as unknown as CampaignInput,
      );
      if (!updated.ok) throw new Error(`update returned ${JSON.stringify(updated)}`);
      const audit = await recentAudit(prisma, createId, "campaign.update");
      const beforeObj = asObj(audit?.beforeJson);
      const afterObj = asObj(audit?.afterJson);
      a9ok =
        audit !== null && beforeObj !== null && afterObj !== null && afterObj.name === "Updated Campaign";
      a9m = `audit=${audit === null ? "none" : `before=${JSON.stringify(audit.beforeJson)} after.name=${JSON.stringify(afterObj?.name)}`}`;
    } catch (error) {
      a9m = `threw: ${errMsg(error)}`;
    }
    record(
      a9ok,
      "(A9) updateCampaign audit before/after non-null, after.name=new name",
      a9m,
    );
  }

  // (A10) updateCampaign with a different slug → SLUG_IMMUTABLE; row byte-identical (every editable field).
  {
    let a10ok = false;
    let a10m = "";
    try {
      const before = await prisma.campaign.findUnique({ where: { id: createId } });
      const result = await updateCampaign(
        ACTOR,
        createId,
        validRaw({ slug: "different-slug", name: "Should Not Apply" }) as unknown as CampaignInput,
      );
      const after = await prisma.campaign.findUnique({ where: { id: createId } });
      a10ok =
        result.ok === false &&
        result.reason === "SLUG_IMMUTABLE" &&
        before !== null &&
        after !== null &&
        fieldsEqual(rowEditable(before), rowEditable(after));
      a10m = `result=${JSON.stringify(result)} before=${JSON.stringify(rowEditable(before))} after=${JSON.stringify(rowEditable(after))}`;
    } catch (error) {
      a10m = `threw: ${errMsg(error)}`;
    }
    record(
      a10ok,
      "(A10) updateCampaign different slug → SLUG_IMMUTABLE, every editable field unchanged",
      a10m,
    );
  }

  // (A11) setCampaignActive(false) audits campaign.archive and flips only isActive.
  {
    let a11ok = false;
    let a11m = "";
    try {
      const beforeRow = await prisma.campaign.findUnique({ where: { id: createId } });
      const toggled = await setCampaignActive(ACTOR, createId, false);
      const afterRow = await prisma.campaign.findUnique({ where: { id: createId } });
      const audit = await recentAudit(prisma, createId, "campaign.archive");
      const beforeObj = asObj(audit?.beforeJson);
      const afterObj = asObj(audit?.afterJson);
      const beforeEditable = rowEditable(beforeRow);
      const afterEditable = rowEditable(afterRow);
      a11ok =
        toggled.ok === true &&
        audit !== null &&
        audit.action === "campaign.archive" &&
        beforeObj !== null &&
        afterObj !== null &&
        beforeObj.isActive === true &&
        afterObj.isActive === false &&
        beforeRow !== null &&
        afterRow !== null &&
        fieldsEqual(beforeEditable, { ...afterEditable, isActive: true });
      a11m = `toggled=${toggled.ok} audit=${audit === null ? "none" : `action=${audit.action} before.isActive=${JSON.stringify(beforeObj?.isActive)} after.isActive=${JSON.stringify(afterObj?.isActive)}`} isActive=${afterRow?.isActive}`;
    } catch (error) {
      a11m = `threw: ${errMsg(error)}`;
    }
    record(
      a11ok,
      "(A11) setCampaignActive(false) → campaign.archive, only isActive flipped",
      a11m,
    );
  }

  // (A12) duplicate slug: second create → SLUG_TAKEN, Campaign count unchanged.
  {
    let a12ok = false;
    let a12m = "";
    try {
      const first = await createCampaign(ACTOR, validRaw({ slug: "probe-a4a-dup" }) as unknown as CampaignInput);
      const countBefore = await prisma.campaign.count();
      const second = await createCampaign(ACTOR, validRaw({ slug: "probe-a4a-dup" }) as unknown as CampaignInput);
      const countAfter = await prisma.campaign.count();
      if (first.ok) createdIds.push(first.id);
      a12ok = first.ok === true && second.ok === false && second.reason === "SLUG_TAKEN" && countBefore === countAfter;
      a12m = `first=${first.ok ? first.id : "fail"} second=${JSON.stringify(second)} count=${countBefore}->${countAfter}`;
    } catch (error) {
      a12m = `threw: ${errMsg(error)}`;
    }
    record(
      a12ok,
      "(A12) duplicate slug → SLUG_TAKEN, Campaign count unchanged",
      a12m,
    );
  }

  // (A13) listCampaigns row carries _count.links for a fixture campaign and exactly the documented keys.
  {
    let a13ok = false;
    let a13m = "";
    let fixtureId = "";
    try {
      const fixture = await ensureProbeCampaign("probe-a4a-links", [
        { label: "L1", destinationUrl: "https://shopee.vn/product/3000/4000", weight: 100 },
        { label: "L2", destinationUrl: "https://shopee.vn/product/3001/4001", weight: 100 },
      ]);
      fixtureId = fixture.campaignId;
      const rows = await listCampaigns();
      const found = rows.find((r) => r.slug === "probe-a4a-links");
      const keys = Object.keys(found ?? {}).sort();
      const documented = [...CAMPAIGN_ROW_KEYS].sort() as string[];
      const exactKeys = keys.length === documented.length && keys.every((k, i) => k === documented[i]);
      a13ok = found !== undefined && found.linkCount === 2 && exactKeys;
      a13m = `slug=probe-a4a-links found=${found !== null} linkCount=${found?.linkCount ?? "-"} keys=${JSON.stringify(keys)} exactKeys=${exactKeys}`;
    } catch (error) {
      a13m = `threw: ${errMsg(error)}`;
    } finally {
      if (fixtureId) {
        try {
          await cleanupProbeCampaign(fixtureId);
        } catch {
          // best effort
        }
      }
    }
    record(a13ok, "(A13) listCampaigns linkCount + exact documented keys", a13m);
  }

  // (A15) resolveActor returns the exact email snapshot for an existing AdminUser.
  {
    const email = `probe-a4a-actor-${Date.now()}-${Math.random().toString(36).slice(2)}@aff.local`;
    let fixture: { id: string; email: string } | null = null;
    let a15ok = false;
    let a15m = "";
    try {
      fixture = await prisma.adminUser.create({
        data: { email, passwordHash: "probe-password-hash", role: "OPERATOR" },
        select: { id: true, email: true },
      });
      if (fixture === null) throw new Error("AdminUser fixture creation returned no row");
      const actor = await resolveActor({ uid: fixture.id, role: "OPERATOR", ver: 0, iat: 0, exp: 0 });
      a15ok = actor.actorId === fixture.id && actor.actorEmail === fixture.email;
      a15m = `actorId=${actor.actorId} actorEmail=${actor.actorEmail}`;
    } catch (error) {
      a15m = `threw: ${errMsg(error)}`;
    }
    record(a15ok, "(A15) resolveActor returns the real AdminUser email", a15m);

    let a16ok = false;
    let a16m = "";
    try {
      if (fixture === null) throw new Error("AdminUser fixture was not created");
      await prisma.adminUser.delete({ where: { id: fixture.id } });
      const actor = await resolveActor({ uid: fixture.id, role: "OPERATOR", ver: 0, iat: 0, exp: 0 });
      a16ok = actor.actorEmail === UNRESOLVED_ACTOR_EMAIL &&
        actor.actorEmail !== fixture.id && actor.actorId === fixture.id;
      a16m = `actorId=${actor.actorId} actorEmail=${actor.actorEmail} uid=${fixture.id}`;
    } catch (error) {
      a16m = `threw: ${errMsg(error)}`;
    } finally {
      if (fixture !== null) {
        try {
          await prisma.adminUser.deleteMany({ where: { id: fixture.id } });
        } catch {
          // best effort; residue line reports truth
        }
      }
    }
    record(a16ok, "(A16) missing AdminUser yields sentinel and preserves uid", a16m);
  }

  // finally: cleanup everything this probe created, then verify residue (A14).
  try {
    // Audit rows reference created campaign ids; delete them first, then campaigns.
    if (createdIds.length > 0) {
      await prisma.adminAuditLog.deleteMany({ where: { entityId: { in: createdIds } } });
      await prisma.campaign.deleteMany({ where: { id: { in: createdIds } } });
    }
  } catch {
    // best effort; residue line reports truth.
  }

  const postCampaigns = await prisma.campaign.count();
  const postAudit = await prisma.adminAuditLog.count();
  const postAdmins = await prisma.adminUser.count();
  record(
    postCampaigns === preCampaigns && postAudit === preAudit && postAdmins === preAdmins,
    "(A14) residue: Campaign, AdminAuditLog, and AdminUser counts back to pre-probe values",
    `campaigns=${preCampaigns}->${postCampaigns} audit=${preAudit}->${postAudit} admins=${preAdmins}->${postAdmins}`,
  );

  await disconnectPrisma();
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  if (failures > 0) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  record(false, "gate threw", errMsg(error));
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = 1;
});
