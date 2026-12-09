import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ChatBot } from "@/components/ChatBot";
import { Nav } from "@/components/Nav";
import { Motion } from "@/components/Motion";
import { Providers } from "@/components/Providers";
import { ServiceWorker } from "@/components/ServiceWorker";
import { SettingsSync } from "@/components/SettingsSync";
import { BOOT_SCRIPT } from "@/lib/settings";

export const metadata: Metadata = {
  title: "RoktoDoot",
  description: "Find blood donors near the hospital, fast.",
  manifest: "/manifest.json",
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
};

export const viewport: Viewport = { themeColor: "#FFF8F7", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The boot script sets theme attributes before React loads, so html's attributes differ from the server's.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
        {/* Crimson Night's typeface. If it can't load (offline), Roboto is used. */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
      </head>
      <body className="min-h-screen bg-surface font-sans text-on-surface antialiased">
        <Providers>
          <div aria-hidden className="glass-bg" />
          <Nav />
          <main className="app-sheet pb-28 md:pb-0">{children}</main>
          <ServiceWorker />
          <Motion />
          <ChatBot />
          <SettingsSync />
        </Providers>
      </body>
    </html>
  );
}
