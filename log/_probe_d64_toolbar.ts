// D64 gate — the campaigns toolbar create button backfill.
//
// Pure static: reads one source file as text. No DB, no Redis, no React render, no fixture
// writes — residue-neutral by construction. Runs standalone exactly like the gate runner spawns
// it: `node --conditions=react-server --import tsx log/_probe_d64_toolbar.ts`.
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.

import { readFileSync } from "node:fs";
import { join } from "node:path";

let total = 0;
let failures = 0;

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

// Removes block and line comments so a token that appears only in prose does not count as a
// code reference. The inspected file uses no strings containing "//".
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const PANEL = "src/app/(admin)/admin/campaigns/CampaignsPanel.tsx";

try {
  const stripped = stripComments(readSource(PANEL));

  // The main return tail = everything after the LAST `return (` in the file. The EmptyState
  // const (which also mentions `openCreate`) precedes the main return, so it is not in the tail.
  const lastReturn = stripped.lastIndexOf("return (");
  const tail = lastReturn >= 0 ? stripped.slice(lastReturn) : "";

  // P0 — exactly two onClick={openCreate}: the toolbar button and the EmptyState button.
  {
    const count = stripped.split("onClick={openCreate}").length - 1;
    record(count === 2, "(P0) exactly two onClick={openCreate} in stripped source", `count=${count}`);
  }

  // P1 — the toolbar Button (variant primary, openCreate, text "Tạo chiến dịch") appears in the
  // main return tail BEFORE the first <DataTable.
  {
    const buttonTag = '<Button variant="primary" onClick={openCreate}>';
    const buttonIdx = tail.indexOf(buttonTag);
    const datatableIdx = tail.indexOf("<DataTable");
    const textOk =
      buttonIdx >= 0 && datatableIdx >= 0 && tail.slice(buttonIdx, datatableIdx).includes("Tạo chiến dịch");
    const ok = buttonIdx >= 0 && datatableIdx >= 0 && buttonIdx < datatableIdx && textOk;
    record(
      ok,
      "(P1) toolbar create Button (Tạo chiến dịch) precedes first <DataTable> in main return tail",
      `buttonIdx=${buttonIdx} datatableIdx=${datatableIdx} text=${textOk}`,
    );
  }

  // P2 — the toolbar container uses the A5c/A8d flex layout class.
  {
    const ok = tail.includes("flex flex-wrap items-center justify-between");
    record(ok, "(P2) main return tail has flex flex-wrap items-center justify-between toolbar", `present=${ok}`);
  }

  // P3 — honest count label driven by rows.length.
  {
    const ok = tail.includes("{rows.length} chiến dịch");
    record(ok, "(P3) main return tail has {rows.length} chiến dịch count label", `present=${ok}`);
  }

  // P4 — EmptyState preserved (title, description) and its const precedes the main return.
  {
    const titleOk = stripped.includes('title="Chưa có chiến dịch"');
    const descOk = stripped.includes('description="Bắt đầu bằng cách tạo chiến dịch đầu tiên."');
    const emptyBeforeReturn =
      stripped.indexOf('title="Chưa có chiến dịch"') >= 0 &&
      stripped.indexOf('title="Chưa có chiến dịch"') < lastReturn;
    const ok = titleOk && descOk && emptyBeforeReturn;
    record(
      ok,
      "(P4) EmptyState preserved: title + description present, const precedes main return",
      `title=${titleOk} desc=${descOk} beforeReturn=${emptyBeforeReturn}`,
    );
  }

  // P5 — openCreate body unchanged: setEditingRow(null); then setDialogOpen(true);
  // PM hardening (NC3): bound the scan to the function BLOCK — an unbounded slice to EOF
  // matched setDialogOpen(true) inside openEdit and passed while openCreate opened nothing.
  {
    const start = stripped.indexOf("function openCreate");
    const full = start >= 0 ? stripped.slice(start) : "";
    const end = full.indexOf("\n  }");
    const body = end >= 0 ? full.slice(0, end) : full;
    const resetIdx = body.indexOf("setEditingRow(null);");
    const openIdx = body.indexOf("setDialogOpen(true);");
    const ok = resetIdx >= 0 && openIdx >= 0 && resetIdx < openIdx;
    record(
      ok,
      "(P5) openCreate resets editingRow(null) then opens dialog(true)",
      `resetIdx=${resetIdx} openIdx=${openIdx}`,
    );
  }

  // P6 — client boundary intact: no service import, no raw-HTML injection, no server-only.
  {
    const libImport = stripped.includes("@/lib/admin/");
    const rawHtml = stripped.includes("dangerouslySetInnerHTML");
    const serverOnly = stripped.includes("server-only");
    record(
      !libImport && !rawHtml && !serverOnly,
      "(P6) client-safe panel: no @/lib/admin import, no dangerouslySetInnerHTML, no server-only",
      `libImport=${libImport} rawHtml=${rawHtml} serverOnly=${serverOnly}`,
    );
  }

  // P7 — dialog wiring intact: open + row props and an onSave that calls router.refresh().
  {
    const openProp = stripped.includes("open={dialogOpen}");
    const rowProp = stripped.includes("row={editingRow}");
    const onSave = stripped.includes("onSave=") && stripped.includes("router.refresh()");
    record(
      openProp && rowProp && onSave,
      "(P7) dialog wiring intact: open={dialogOpen}, row={editingRow}, onSave -> router.refresh()",
      `open=${openProp} row=${rowProp} onSaveRefresh=${onSave}`,
    );
  }
} catch (error: unknown) {
  record(false, "(P?) gate threw", errMsg(error));
}

console.log(`TOTAL=${total} FAILURES=${failures}`);
process.exit(failures > 0 ? 1 : 0);
