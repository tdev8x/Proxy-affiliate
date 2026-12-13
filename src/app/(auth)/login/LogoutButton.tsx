"use client";

import { Icon } from "@/components/admin/Icon";
import { logoutAction } from "./logout-action";

export function LogoutButton() {
  return (
    <form action={logoutAction}>
      <button className="icon-button" type="submit" aria-label="Đăng xuất" title="Đăng xuất">
        <Icon name="logout" />
      </button>
    </form>
  );
}
