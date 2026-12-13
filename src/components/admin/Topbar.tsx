"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { Icon } from "./Icon";
import { navigation, Sidebar } from "./Sidebar";
import { PublicOrigin } from "./RouteCopy";

function fold(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
}

function QuickNavigation() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const router = useRouter();
  const matches = navigation.filter(({ group, label, href }) => fold(group + " " + label + " " + href).includes(fold(query.trim())));
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      dialog.current?.showModal();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  return (
    <>
      <button type="button" aria-label="Tìm trang quản trị" onClick={() => dialog.current?.showModal()}
        className="flex h-9 items-center gap-2 rounded-lg px-2 text-sm text-content-muted transition-colors hover:text-content sm:w-60 sm:border sm:border-border sm:bg-surface-sunken sm:px-3">
        <Icon name="search" size={17} /><span className="hidden sm:block">Tìm nhanh</span>
        <kbd className="ml-auto hidden rounded border border-border px-1.5 text-[11px] sm:block">Ctrl K</kbd>
      </button>
      <dialog ref={dialog} onClose={() => setQuery("")} aria-label="Tìm trang quản trị"
        className="quick-dialog w-[min(92vw,30rem)] rounded-2xl border border-border bg-surface text-content"
        onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <Icon name="search" />
          <input autoFocus type="search" placeholder="Tìm trang quản trị…" aria-label="Tên trang" value={query}
            className="min-w-0 flex-1 bg-transparent py-1 text-base outline-none" onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches[0] && !e.nativeEvent.isComposing) {
                dialog.current?.close();
                router.push(matches[0].href);
              }
            }} />
          <button className="icon-button" aria-label="Đóng" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        </div>
        <div className="max-h-[60dvh] overflow-y-auto p-2">
          {matches.map(({ href, label, icon }, i) => (
            <Link key={href} className="rail-link" href={href} onClick={() => dialog.current?.close()}>
              <Icon name={icon} />{label}{i === 0 && <span className="ml-auto text-xs">Enter ↵</span>}
            </Link>
          ))}
          {!matches.length && <p className="p-5 text-center text-sm text-content-muted">Không tìm thấy trang phù hợp.</p>}
        </div>
      </dialog>
    </>
  );
}

export function AdminShell({ email, publicOrigin, children }: { email: string; publicOrigin: string; children: ReactNode }) {
  const pathname = usePathname();
  const current = navigation.find((item) => item.href === pathname);
  const drawer = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [compact, setCompact] = useState(false);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const close = () => drawer.current?.close();
    desktop.addEventListener("change", close);
    return () => desktop.removeEventListener("change", close);
  }, []);

  return (
    <div className="admin-shell flex min-h-dvh bg-surface-sunken text-content">
      <a href="#main" className="sr-only z-50 bg-surface p-3 focus:not-sr-only focus:fixed">Đến nội dung chính</a>
      <div className={`sticky top-0 hidden h-dvh shrink-0 overflow-hidden border-r border-border transition-[width] lg:block ${compact ? "w-[74px]" : "w-[234px]"}`}>
        <Sidebar compact={compact} email={email} />
      </div>
      <dialog ref={drawer} aria-label="Menu quản trị" className="drawer m-0 h-dvh max-h-dvh w-[min(85vw,280px)] bg-surface text-content"
        onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <Sidebar email={email} compact={false} close={() => drawer.current?.close()} />
      </dialog>
      <div className="min-w-0 flex-1">
        <header className="admin-bar sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-border bg-surface-sunken/95 px-3 backdrop-blur-md sm:px-6 xl:px-8">
          <button className="icon-button lg:!hidden" type="button" aria-label="Mở menu" onClick={() => drawer.current?.showModal()}><Icon name="menu" size={21} /></button>
          <button className="icon-button !hidden lg:!inline-flex" type="button" aria-label={compact ? "Mở rộng thanh bên" : "Thu gọn thanh bên"}
            aria-expanded={!compact} onClick={() => setCompact(!compact)}><Icon name="panel" size={19} /></button>
          <nav aria-label="Vị trí hiện tại" className="flex min-w-0 flex-1 items-center gap-2 text-sm text-content-muted">
            <span className="mr-2 hidden h-4 border-l border-border sm:block" />
            <span className="hidden sm:inline">{current?.group}</span><Icon name="next" size={14} className="hidden sm:block" />
            <span className="truncate font-medium text-content">{current?.label ?? "Quản trị"}</span>
          </nav>
          <QuickNavigation />
          <button type="button" title="Tải lại dữ liệu" aria-label="Tải lại dữ liệu" disabled={pending}
            onClick={() => startTransition(() => router.refresh())} className="icon-button">
            <Icon name="refresh" className={pending ? "animate-spin" : undefined} />
          </button>
        </header>
        <main id="main" key={pathname} className="admin-content mx-auto w-full max-w-[1620px] p-4 sm:p-6 xl:p-8">
          <PublicOrigin.Provider value={publicOrigin}>{children}</PublicOrigin.Provider>
        </main>
      </div>
    </div>
  );
}
