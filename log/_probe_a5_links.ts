// A5a gate — validated AffiliateLink contract (parseLinkInput) + mutation layer (create /
// update / setLinkArchived) + audit trail, proven headlessly.
//
// Exactly 16 checks (L1–L7 pure, no DB; L8–L16 real DB). Prints TOTAL=<n> FAILURES=<n> as
// the LAST line; EXIT != 0 ⇔ FAILURES > 0. Cleans every row it creates (fixtures are created
// through the NEW mutation layer, audit rows and campaigns removed in finally) so the suite's
// residue stays at zero (Campaign, AffiliateLink, AdminAuditLog back to pre-probe values).
//
// Run: npx tsx --conditions=react-server log/_probe_a5_links.ts

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { parseLinkInput, type LinkInput } from "@/lib/admin/link-schema";
import {
  createLink,
  listLinks,
  setLinkArchived,
  updateLink,
  LINK_ROW_KEYS,
  type LinkActor,
} from "@/lib/admin/links";
import { hashDestinationUrl } from "@/lib/rotator/url-hash";
import { cleanupProbeCampaign, ensureProbeCampaign } from "./_probe_support";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const LABEL_200 = "x".repeat(200);
const LABEL_201 = "x".repeat(201);
const TAG_65 = "t".repeat(65);

const ACTOR: LinkActor = { actorId: "probe-a5a-actor", actorEmail: "probe-a5a@aff.local" };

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
    campaignId: "camp-x",
    label: "Demo Link",
    destinationUrl: "https://x.test/a",
    provider: "SHOPEE",
    weight: 100,
    role: "DEAL",
    tags: [],
    isActive: true,
    ...overrides,
  } as Record<string, unknown>;
}

function fieldsEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A Json cell reads back as JS null for both SQL NULL and JSON null; treat only objects as objects. */
function asObj(json: unknown): Record<string, unknown> | null {
  return typeof json === "object" && json !== null && !Array.isArray(json)
    ? (json as Record<string, unknown>)
    : null;
}

function errOf(result: { ok: false; errors: Readonly<Record<string, string>> }, key: string): string {
  const value = result.errors[key];
  return value === undefined ? "-" : value;
}

type EditableRow = {
  label: string;
  destinationUrl: string;
  provider: string;
  weight: number;
  isActive: boolean;
  role: string;
  tags: string[];
};

function rowEditable(row: EditableRow | null): EditableRow | null {
  if (row === null) return null;
  return {
    label: row.label,
    destinationUrl: row.destinationUrl,
    provider: row.provider,
    weight: row.weight,
    isActive: row.isActive,
    role: row.role,
    tags: row.tags,
  };
}

function recentAudit(prisma: ReturnType<typeof getPrisma>, entityId: string, action: string) {
  return prisma.adminAuditLog.findFirst({
    where: { entityId, action },
    orderBy: { createdAt: "desc" },
  });
}

// ================================================================== L1–L7: pure (no DB)

// (L1) parseLinkInput accepts a fully valid input (every field explicit).
{
  const all: LinkInput = {
    campaignId: "camp-x",
    label: "Fully Valid",
    destinationUrl: "https://shopee.vn/product/1000/2000",
    provider: "TIKTOK_SHOP",
    weight: 500,
    role: "HUB",
    tags: ["sale", "hot"],
    isActive: false,
  };
  const parsed = parseLinkInput(all);
  const ok =
    parsed.ok === true &&
    parsed.value.campaignId === all.campaignId &&
    parsed.value.label === all.label &&
    parsed.value.destinationUrl === all.destinationUrl &&
    parsed.value.provider === all.provider &&
    parsed.value.weight === all.weight &&
    parsed.value.role === all.role &&
    fieldsEqual(parsed.value.tags, ["sale", "hot"]) &&
    parsed.value.isActive === false;
  record(ok, "(L1) parseLinkInput accepts fully valid input (all fields)", `parsed=${JSON.stringify(parsed.ok ? parsed.value : parsed)}`);
}

// (L2) label trims; rejects empty and 201; accepts 200.
{
  const trimmed = parseLinkInput(validRaw({ label: "  Hello  " }));
  const empty = parseLinkInput(validRaw({ label: "   " }));
  const tooLong = parseLinkInput(validRaw({ label: LABEL_201 }));
  const atLimit = parseLinkInput(validRaw({ label: LABEL_200 }));
  const ok =
    trimmed.ok === true && trimmed.value.label === "Hello" &&
    empty.ok === false && Object.prototype.hasOwnProperty.call(empty.errors, "label") &&
    tooLong.ok === false && Object.prototype.hasOwnProperty.call(tooLong.errors, "label") &&
    atLimit.ok === true;
  record(
    ok,
    "(L2) label trims and bounds (trim ok / empty / 201 / 200)",
    `trimmed=${JSON.stringify(trimmed.ok ? trimmed.value.label : "-")} empty=${empty.ok ? "ok" : errOf(empty, "label")} tooLong=${tooLong.ok ? "ok" : errOf(tooLong, "label")} atLimit=${atLimit.ok ? "ok" : "-"}`,
  );
}

// (L3) destinationUrl scheme: javascript:/data:/protocol-relative/relative rejected; https ok.
{
  const okUrl = parseLinkInput(validRaw({ destinationUrl: "https://x.test/a" }));
  const js = parseLinkInput(validRaw({ destinationUrl: "javascript:alert(1)" }));
  const data = parseLinkInput(validRaw({ destinationUrl: "data:text/plain,x" }));
  const protoRelative = parseLinkInput(validRaw({ destinationUrl: "//host/x" }));
  const relative = parseLinkInput(validRaw({ destinationUrl: "relative/path" }));
  const ok =
    okUrl.ok === true &&
    js.ok === false && Object.prototype.hasOwnProperty.call(js.errors, "destinationUrl") &&
    data.ok === false && Object.prototype.hasOwnProperty.call(data.errors, "destinationUrl") &&
    protoRelative.ok === false && Object.prototype.hasOwnProperty.call(protoRelative.errors, "destinationUrl") &&
    relative.ok === false && Object.prototype.hasOwnProperty.call(relative.errors, "destinationUrl");
  record(
    ok,
    "(L3) destinationUrl scheme rejects js/data/protocol-relative/relative",
    `https=${okUrl.ok ? "ok" : "fail"} js=${js.ok ? "ok" : "err"} data=${data.ok ? "ok" : "err"} protoRelative=${protoRelative.ok ? "ok" : "err"} relative=${relative.ok ? "ok" : "err"}`,
  );
}

{
  const vn = parseLinkInput(validRaw({ countryCode: " vn " }));
  const global = parseLinkInput(validRaw({ countryCode: "" }));
  const bad = ["XX", "T1", "ZZ", "VN1", "ﬀ", 42].every(countryCode => !parseLinkInput(validRaw({ countryCode })).ok);
  record(vn.ok && vn.value.countryCode === "VN" && global.ok && global.value.countryCode === null && bad,
    "(Geo) validate and normalize optional country", "VN / blank / invalid");
}

// (L4) weight: 0 ok, 10000 ok; -1 / 10001 / 1.5 / "10" err.
{
  const zero = parseLinkInput(validRaw({ weight: 0 }));
  const max = parseLinkInput(validRaw({ weight: 10000 }));
  const neg = parseLinkInput(validRaw({ weight: -1 }));
  const over = parseLinkInput(validRaw({ weight: 10001 }));
  const frac = parseLinkInput(validRaw({ weight: 1.5 }));
  const str = parseLinkInput(validRaw({ weight: "10" }));
  const ok =
    zero.ok === true && zero.value.weight === 0 &&
    max.ok === true && max.value.weight === 10000 &&
    neg.ok === false && Object.prototype.hasOwnProperty.call(neg.errors, "weight") &&
    over.ok === false && Object.prototype.hasOwnProperty.call(over.errors, "weight") &&
    frac.ok === false && Object.prototype.hasOwnProperty.call(frac.errors, "weight") &&
    str.ok === false && Object.prototype.hasOwnProperty.call(str.errors, "weight");
  record(
    ok,
    "(L4) weight bounds and integer-only (0/10000 ok, -1/10001/1.5/\"10\" err)",
    `0=${zero.ok} 10000=${max.ok} -1=${neg.ok ? "ok" : "err"} 10001=${over.ok ? "ok" : "err"} 1.5=${frac.ok ? "ok" : "err"} "10"=${str.ok ? "ok" : "err"}`,
  );
}

// (L5) provider enum: FACEBOOK err; four valid ok; missing ⇒ OTHER.
{
  const bad = parseLinkInput(validRaw({ provider: "FACEBOOK" }));
  const shopee = parseLinkInput(validRaw({ provider: "SHOPEE" }));
  const lazada = parseLinkInput(validRaw({ provider: "LAZADA" }));
  const tiktok = parseLinkInput(validRaw({ provider: "TIKTOK_SHOP" }));
  const other = parseLinkInput(validRaw({ provider: "OTHER" }));
  const missing = parseLinkInput(validRaw({ provider: undefined }));
  const ok =
    bad.ok === false && Object.prototype.hasOwnProperty.call(bad.errors, "provider") &&
    shopee.ok === true && shopee.value.provider === "SHOPEE" &&
    lazada.ok === true && lazada.value.provider === "LAZADA" &&
    tiktok.ok === true && tiktok.value.provider === "TIKTOK_SHOP" &&
    other.ok === true && other.value.provider === "OTHER" &&
    missing.ok === true && missing.value.provider === "OTHER";
  record(
    ok,
    "(L5) provider enum (FACEBOOK err, 4 valid ok, missing ⇒ OTHER)",
    `bad=${bad.ok ? "ok" : "err"} shopee=${shopee.ok ? shopee.value.provider : "fail"} lazada=${lazada.ok} tiktok=${tiktok.ok} other=${other.ok} missing=${missing.ok ? missing.value.provider : "fail"}`,
  );
}

// (L6) role enum: PRIMARY err; HUB/DEAL ok; missing ⇒ DEAL.
{
  const bad = parseLinkInput(validRaw({ role: "PRIMARY" }));
  const hub = parseLinkInput(validRaw({ role: "HUB" }));
  const deal = parseLinkInput(validRaw({ role: "DEAL" }));
  const missing = parseLinkInput(validRaw({ role: undefined }));
  const ok =
    bad.ok === false && Object.prototype.hasOwnProperty.call(bad.errors, "role") &&
    hub.ok === true && hub.value.role === "HUB" &&
    deal.ok === true && deal.value.role === "DEAL" &&
    missing.ok === true && missing.value.role === "DEAL";
  record(
    ok,
    "(L6) role enum (PRIMARY err, HUB/DEAL ok, missing ⇒ DEAL)",
    `bad=${bad.ok ? "ok" : "err"} hub=${hub.ok ? hub.value.role : "fail"} deal=${deal.ok ? deal.value.role : "fail"} missing=${missing.ok ? missing.value.role : "fail"}`,
  );
}

// (L7) tags: string vs array, trim, drop empties, dedupe; >32 err; 65-char tag err; comma err.
{
  const fromString = parseLinkInput(validRaw({ tags: " a, ,b,a " }));
  const fromArray = parseLinkInput(validRaw({ tags: ["b", "a", "b"] }));
  const tooMany = parseLinkInput(validRaw({ tags: Array.from({ length: 33 }, (_, i) => `t${i}`) }));
  const longTag = parseLinkInput(validRaw({ tags: [TAG_65] }));
  const commaTag = parseLinkInput(validRaw({ tags: ["a,b"] }));
  const ok =
    fromString.ok === true && fieldsEqual(fromString.value.tags, ["a", "b"]) &&
    fromArray.ok === true && fieldsEqual(fromArray.value.tags, ["b", "a"]) &&
    tooMany.ok === false && Object.prototype.hasOwnProperty.call(tooMany.errors, "tags") &&
    longTag.ok === false && Object.prototype.hasOwnProperty.call(longTag.errors, "tags") &&
    commaTag.ok === false && Object.prototype.hasOwnProperty.call(commaTag.errors, "tags");
  record(
    ok,
    "(L7) tags normalization (string/array/dedupe/32 cap/65-char/comma)",
    `string=${JSON.stringify(fromString.ok ? fromString.value.tags : "fail")} array=${JSON.stringify(fromArray.ok ? fromArray.value.tags : "fail")} tooMany=${tooMany.ok ? "ok" : "err"} longTag=${longTag.ok ? "ok" : "err"} commaTag=${commaTag.ok ? "ok" : "err"}`,
  );
}

// ================================================================== L8–L16: real DB

async function main(): Promise<void> {
  const prisma = getPrisma();
  const preCampaigns = await prisma.campaign.count();
  const preLinks = await prisma.affiliateLink.count();
  const preAudit = await prisma.adminAuditLog.count();

  const createdLinkIds: string[] = [];
  const campaignIds: string[] = [];

  const campA = await ensureProbeCampaign("probe-a5a-a", []);
  const campB = await ensureProbeCampaign("probe-a5a-b", []);
  campaignIds.push(campA.campaignId, campB.campaignId);

  // (L8) createLink writes the row with urlHash === hashDestinationUrl(destinationUrl) + audit
  // link.create (before=null, after non-null).
  let mainLinkId = "";
  {
    let l8ok = false;
    let l8m = "";
    try {
      const dest = "https://x.test/a5a-create";
      const created = await createLink(
        ACTOR,
        validRaw({ campaignId: campA.campaignId, label: "Create Me", countryCode: "US", destinationUrl: dest }) as unknown as LinkInput,
      );
      if (!created.ok) throw new Error(`create returned ${JSON.stringify(created)}`);
      mainLinkId = created.id;
      createdLinkIds.push(created.id);
      const row = await prisma.affiliateLink.findUnique({
        where: { id: created.id },
        select: { urlHash: true, destinationUrl: true },
      });
      const audit = await recentAudit(prisma, created.id, "link.create");
      const afterObj = asObj(audit?.afterJson);
      l8ok =
        row !== null &&
        row.urlHash === hashDestinationUrl(dest) &&
        audit !== null &&
        audit.beforeJson === null &&
        afterObj !== null &&
        afterObj.label === "Create Me" && afterObj.countryCode === "US";
      l8m = `id=${created.id} urlHashMatch=${row?.urlHash === hashDestinationUrl(dest)} audit=${audit === null ? "none" : `action=${audit.action} before=${JSON.stringify(audit.beforeJson)} after=${afterObj === null ? "null" : "obj"}`}`;
    } catch (error) {
      l8m = `threw: ${errMsg(error)}`;
    }
    record(
      l8ok,
      "(L8) createLink writes urlHash=hash(destinationUrl) + audit link.create (before=null, after non-null)",
      l8m,
    );
  }

  // (L9) updateLink changes fields + audit link.update (before/after non-null).
  {
    let l9ok = false;
    let l9m = "";
    try {
      const updated = await updateLink(
        ACTOR,
        mainLinkId,
        validRaw({
          campaignId: campA.campaignId,
          label: "Updated",
          countryCode: "VN",
          destinationUrl: "https://x.test/a5a-updated",
          provider: "LAZADA",
          weight: 250,
          role: "HUB",
          tags: ["sale", "hot"],
          isActive: false,
        }) as unknown as LinkInput,
      );
      if (!updated.ok) throw new Error(`update returned ${JSON.stringify(updated)}`);
      const row = await prisma.affiliateLink.findUnique({ where: { id: mainLinkId } });
      const audit = await recentAudit(prisma, mainLinkId, "link.update");
      const beforeObj = asObj(audit?.beforeJson);
      const afterObj = asObj(audit?.afterJson);
      l9ok =
        row !== null &&
        row.label === "Updated" && row.countryCode === "VN" &&
        row.destinationUrl === "https://x.test/a5a-updated" &&
        row.provider === "LAZADA" &&
        row.weight === 250 &&
        row.role === "HUB" &&
        row.isActive === false &&
        audit !== null && beforeObj !== null && afterObj !== null &&
        afterObj.label === "Updated" && afterObj.countryCode === "VN" && beforeObj.countryCode === "US";
      l9m = `updated=${updated.ok} label=${row?.label} provider=${row?.provider} weight=${row?.weight} role=${row?.role} isActive=${row?.isActive} audit=${audit === null ? "none" : `before=obj after.label=${JSON.stringify(afterObj?.label)}`}`;
    } catch (error) {
      l9m = `threw: ${errMsg(error)}`;
    }
    record(l9ok, "(L9) updateLink changes fields + audit link.update (before/after non-null)", l9m);
  }

  // (L10) updateLink with a different campaignId → LINK_CAMPAIGN_IMMUTABLE; every editable
  // field byte-identical.
  {
    let l10ok = false;
    let l10m = "";
    try {
      const created = await createLink(
        ACTOR,
        validRaw({ campaignId: campA.campaignId, label: "Immutable", destinationUrl: "https://x.test/a5a-immutable" }) as unknown as LinkInput,
      );
      if (!created.ok) throw new Error(`create returned ${JSON.stringify(created)}`);
      createdLinkIds.push(created.id);
      const before = await prisma.affiliateLink.findUnique({ where: { id: created.id } });
      const result = await updateLink(
        ACTOR,
        created.id,
        validRaw({ campaignId: campB.campaignId, label: "Should Not Apply", destinationUrl: "https://x.test/a5a-immutable" }) as unknown as LinkInput,
      );
      const after = await prisma.affiliateLink.findUnique({ where: { id: created.id } });
      l10ok =
        result.ok === false &&
        result.reason === "LINK_CAMPAIGN_IMMUTABLE" &&
        before !== null && after !== null &&
        fieldsEqual(rowEditable(before), rowEditable(after));
      l10m = `result=${JSON.stringify(result)} unchanged=${fieldsEqual(rowEditable(before), rowEditable(after))}`;
    } catch (error) {
      l10m = `threw: ${errMsg(error)}`;
    }
    record(
      l10ok,
      "(L10) updateLink different campaignId → LINK_CAMPAIGN_IMMUTABLE, every editable field unchanged",
      l10m,
    );
  }

  // (L11) duplicate URL in the same campaign → DUPLICATE_URL with count unchanged; the SAME
  // destination URL in a second campaign ⇒ ok.
  {
    let l11ok = false;
    let l11m = "";
    try {
      const dupUrl = "https://x.test/a5a-dup";
      const first = await createLink(
        ACTOR,
        validRaw({ campaignId: campA.campaignId, label: "Dup A", destinationUrl: dupUrl }) as unknown as LinkInput,
      );
      if (!first.ok) throw new Error(`first create returned ${JSON.stringify(first)}`);
      createdLinkIds.push(first.id);
      const countBefore = await prisma.affiliateLink.count();
      const second = await createLink(
        ACTOR,
        validRaw({ campaignId: campA.campaignId, label: "Dup A2", destinationUrl: dupUrl }) as unknown as LinkInput,
      );
      const countAfter = await prisma.affiliateLink.count();
      const inOther = await createLink(
        ACTOR,
        validRaw({ campaignId: campB.campaignId, label: "Dup B", destinationUrl: dupUrl }) as unknown as LinkInput,
      );
      if (inOther.ok) createdLinkIds.push(inOther.id);
      l11ok =
        second.ok === false && second.reason === "DUPLICATE_URL" &&
        countBefore === countAfter &&
        inOther.ok === true;
      l11m = `second=${JSON.stringify(second)} count=${countBefore}->${countAfter} other=${inOther.ok}`;
    } catch (error) {
      l11m = `threw: ${errMsg(error)}`;
    }
    record(
      l11ok,
      "(L11) duplicate URL same campaign → DUPLICATE_URL count unchanged; same URL second campaign ok",
      l11m,
    );
  }

  // (L12) setLinkArchived(true) ⇒ archivedAt non-null + audit link.archive;
  // setLinkArchived(false) ⇒ null + audit link.restore.
  {
    let l12ok = false;
    let l12m = "";
    try {
      const arch = await setLinkArchived(ACTOR, mainLinkId, true);
      const rowArchived = await prisma.affiliateLink.findUnique({ where: { id: mainLinkId }, select: { archivedAt: true } });
      const auditArchive = await recentAudit(prisma, mainLinkId, "link.archive");
      const restore = await setLinkArchived(ACTOR, mainLinkId, false);
      const rowRestored = await prisma.affiliateLink.findUnique({ where: { id: mainLinkId }, select: { archivedAt: true } });
      const auditRestore = await recentAudit(prisma, mainLinkId, "link.restore");
      l12ok =
        arch.ok === true && rowArchived?.archivedAt instanceof Date &&
        auditArchive !== null && auditArchive.action === "link.archive" &&
        restore.ok === true && rowRestored?.archivedAt === null &&
        auditRestore !== null && auditRestore.action === "link.restore";
      l12m = `archived=${rowArchived?.archivedAt instanceof Date} archiveAudit=${auditArchive?.action ?? "none"} restored=${rowRestored?.archivedAt === null} restoreAudit=${auditRestore?.action ?? "none"}`;
    } catch (error) {
      l12m = `threw: ${errMsg(error)}`;
    }
    record(
      l12ok,
      "(L12) setLinkArchived(true) archivedAt+link.archive; (false) null+link.restore",
      l12m,
    );
  }

  // (L13) updateLink / setLinkArchived on an unknown id ⇒ NOT_FOUND.
  {
    let l13ok = false;
    let l13m = "";
    try {
      const upd = await updateLink(
        ACTOR,
        "nonexistent-link-id",
        validRaw({ campaignId: campA.campaignId }) as unknown as LinkInput,
      );
      const arch = await setLinkArchived(ACTOR, "nonexistent-link-id", true);
      l13ok =
        upd.ok === false && upd.reason === "NOT_FOUND" &&
        arch.ok === false && arch.reason === "NOT_FOUND";
      l13m = `update=${JSON.stringify(upd)} setArchived=${JSON.stringify(arch)}`;
    } catch (error) {
      l13m = `threw: ${errMsg(error)}`;
    }
    record(l13ok, "(L13) updateLink/setLinkArchived unknown id → NOT_FOUND", l13m);
  }

  // (L14) listLinks returns rows with exactly LINK_ROW_KEYS (12 keys) and urlHash absent.
  {
    let l14ok = false;
    let l14m = "";
    try {
      const rows = await listLinks(campA.campaignId);
      const sample = rows[0];
      const keys = Object.keys(sample ?? {}).sort();
      const documented = [...LINK_ROW_KEYS].sort() as string[];
      const exactKeys = keys.length === documented.length && keys.every((k, i) => k === documented[i]);
      const noUrlHash = sample !== undefined && !Object.prototype.hasOwnProperty.call(sample, "urlHash");
      l14ok = sample !== undefined && exactKeys && noUrlHash && LINK_ROW_KEYS.length === 12 && keys.includes("countryCode");
      l14m = `rows=${rows.length} keyCount=${keys.length} exactKeys=${exactKeys} noUrlHash=${noUrlHash}`;
    } catch (error) {
      l14m = `threw: ${errMsg(error)}`;
    }
    record(
      l14ok,
      "(L14) listLinks rows have exactly LINK_ROW_KEYS (12 keys), urlHash absent",
      l14m,
    );
  }

  // (L15) createLink with a missing campaign id ⇒ CAMPAIGN_NOT_FOUND.
  {
    let l15ok = false;
    let l15m = "";
    try {
      const created = await createLink(
        ACTOR,
        validRaw({ campaignId: "no-such-campaign-xyz", destinationUrl: "https://x.test/a5a-orphan" }) as unknown as LinkInput,
      );
      l15ok = created.ok === false && created.reason === "CAMPAIGN_NOT_FOUND";
      l15m = `result=${JSON.stringify(created)}`;
    } catch (error) {
      l15m = `threw: ${errMsg(error)}`;
    }
    record(l15ok, "(L15) createLink missing campaign → CAMPAIGN_NOT_FOUND", l15m);
  }

  // finally: remove audit rows for every entity this probe touched, then tear down fixtures,
  // then verify residue (L16).
  try {
    const entityIds = [...createdLinkIds, ...campaignIds];
    if (entityIds.length > 0) {
      await prisma.adminAuditLog.deleteMany({ where: { entityId: { in: entityIds } } });
    }
    for (const id of campaignIds) {
      if (id) await cleanupProbeCampaign(id);
    }
  } catch {
    // best effort; residue line reports truth.
  }

  const postCampaigns = await prisma.campaign.count();
  const postLinks = await prisma.affiliateLink.count();
  const postAudit = await prisma.adminAuditLog.count();
  record(
    postCampaigns === preCampaigns && postLinks === preLinks && postAudit === preAudit,
    "(L16) residue: Campaign, AffiliateLink, AdminAuditLog counts back to pre-probe values",
    `campaigns=${preCampaigns}->${postCampaigns} links=${preLinks}->${postLinks} audit=${preAudit}->${postAudit}`,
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
