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

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const PANEL = "src/app/(admin)/admin/campaigns/CampaignsPanel.tsx";

try {
  const stripped = stripComments(readSource(PANEL));

  const lastReturn = stripped.lastIndexOf("return (");
  const tail = lastReturn >= 0 ? stripped.slice(lastReturn) : "";

  {
    const count = stripped.split("onClick={openCreate}").length - 1;
    record(count === 2, "(P0) exactly two onClick={openCreate} in stripped source", `count=${count}`);
  }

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

  {
    const ok = tail.includes("flex flex-wrap items-center justify-between");
    record(ok, "(P2) main return tail has flex flex-wrap items-center justify-between toolbar", `present=${ok}`);
  }

  {
    const ok = tail.includes("{rows.length} chiến dịch");
    record(ok, "(P3) main return tail has {rows.length} chiến dịch count label", `present=${ok}`);
  }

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
