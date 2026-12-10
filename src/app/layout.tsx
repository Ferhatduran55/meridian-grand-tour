import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

/**
 * Fonts load from the stylesheet at runtime rather than through
 * `next/font/google`, so the build never depends on a network fetch and the
 * page keeps rendering in the fallback stacks if the CDN is unavailable.
 */
const FONT_STYLESHEET =
  "https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@400;600;700;800&family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600&display=swap";

export const metadata: Metadata = {
  title: "MERIDIAN // Grand Tour — Global 3D Roadtrip & Social Companion",
  description:
    "A browser-playable 3D global driving and social companion simulation: procedural world, living cockpit, diegetic smartphone OS and drift-corrected ride rooms.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={FONT_STYLESHEET} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
