import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./panels.css";

export const metadata: Metadata = {
  title: { default: "Live OS", template: "%s · Live OS" },
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { themeColor: "#eef1f6", viewportFit: "cover", interactiveWidget: "resizes-content" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="bg">
      <body>{children}</body>
    </html>
  );
}
