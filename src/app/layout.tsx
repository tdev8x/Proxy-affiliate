import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Proxy Affiliate | TDev Team",
  icons: { icon: "/proxyaff-mark.svg" },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
