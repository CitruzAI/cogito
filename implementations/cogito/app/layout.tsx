import "@copilotkit/react-core/v2/styles.css";
import "./globals.css";
import { Inter } from "next/font/google";
import { APP_DESCRIPTION, APP_NAME, APP_TAGLINE } from "@/lib/app-info";

// System font first (SF Pro on Apple devices); Inter is the fallback everywhere else.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata = {
  title: `${APP_NAME} · ${APP_TAGLINE}`,
  description: `${APP_TAGLINE} ${APP_DESCRIPTION}`,
  applicationName: APP_NAME,
};
export const viewport = {
  width: "device-width",
  initialScale: 1,
  // The on-screen keyboard shrinks the layout instead of overlaying it, so 100dvh ends above the keyboard and the
  // composer stays at the bottom of what's visible (Chrome on Android otherwise scrolls the page and the composer jumps up).
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f5f7" },
    { media: "(prefers-color-scheme: dark)", color: "#1c1c1e" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>{children}</body>
    </html>
  );
}
