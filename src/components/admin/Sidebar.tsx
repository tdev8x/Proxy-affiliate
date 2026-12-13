"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogoutButton } from "@/app/(auth)/login/LogoutButton";
import { Brand, Icon, type IconName } from "./Icon";

export const navigation = [
  { group: "Vận hành", label: "Tổng quan", href: "/admin", icon: "overview" },
  { group: "Vận hành", label: "Chiến dịch", href: "/admin/campaigns", icon: "campaigns" },
  { group: "Vận hành", label: "Kho liên kết", href: "/admin/links", icon: "links" },
  { group: "Vận hành", label: "Nền tảng", href: "/admin/settings/platforms", icon: "platforms" },
  { group: "Giám sát", label: "Nhật ký click", href: "/admin/logs", icon: "logs" },
  { group: "Giám sát", label: "Khách truy cập", href: "/admin/visitors", icon: "visitors" },
  { group: "Giám sát", label: "Chống bot", href: "/admin/security", icon: "security" },
  { group: "Hệ thống", label: "Cấu hình", href: "/admin/settings", icon: "settings" },
  { group: "Hệ thống", label: "Hướng dẫn", href: "/admin/guide", icon: "guide" },
  { group: "Hệ thống", label: "Lịch sử quản trị", href: "/admin/audit", icon: "audit" },
  { group: "Hệ thống", label: "Thông báo", href: "/admin/changelog", icon: "changelog" },
] satisfies { group: string; label: string; href: string; icon: IconName }[];

export function Sidebar({ email, compact, close }: { email: string; compact: boolean; close?: () => void }) {
  const pathname = usePathname();
  return (
    <aside className="rail flex h-full flex-col bg-surface" aria-label="Quản trị Proxy Affiliate">
      <div className="flex h-16 shrink-0 items-center justify-between px-5">
        <Link href="/admin" onClick={close} aria-label="Proxy Affiliate" className="flex min-w-0 max-w-[205px] items-center"><Brand compact={compact} /></Link>
        {close && <button className="icon-button" onClick={close} aria-label="Đóng menu"><Icon name="close" /></button>}
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-4" aria-label="Điều hướng quản trị">
        {navigation.map(({ label, href, icon, group }, index) => (
          <div key={href}>
            {group !== navigation[index - 1]?.group && (compact
              ? <hr className="my-4 border-border" />
              : <div className="rail-heading mb-2 mt-6 px-3 text-[11px] font-semibold uppercase tracking-[.13em] text-content-subtle">{group}</div>)}
            <Link href={href} onClick={close} title={compact ? label : undefined} aria-label={label}
              aria-current={pathname === href ? "page" : undefined}
              className={`rail-link ${compact ? "justify-center" : ""}`}>
              <Icon name={icon} size={19} />{!compact && label}
            </Link>
          </div>
        ))}
      </nav>
      <div className={`flex items-center gap-2.5 border-t border-border p-4 ${compact ? "justify-center" : ""}`}>
        {!compact && <>
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-semibold uppercase text-accent">{email.slice(0, 2)}</span>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium">Quản trị viên</div>
            <p title={email} className="truncate text-xs text-content-muted">{email}</p>
          </div>
        </>}
        <LogoutButton />
      </div>
    </aside>
  );
}
