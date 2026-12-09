import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import "./pages.css";
import { WalletProvider } from "@/components/WalletProvider";

/**
 * Geist has no entry in next/font/google at this Next version, so the woff2 subsets are
 * self-hosted: latin covers almost everything, latin-ext the rest. Both are chained in the
 * CSS font stack so a glyph outside basic Latin does not fall back to another face.
 */
const geist = localFont({
  src: "./fonts/Geist-latin.woff2",
  variable: "--font-geist",
  weight: "100 900",
  display: "swap",
});

const geistExt = localFont({
  src: "./fonts/Geist-latin-ext.woff2",
  variable: "--font-geist-ext",
  weight: "100 900",
  display: "swap",
});

const geistMono = localFont({
  src: "./fonts/GeistMono-latin.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
});

const geistMonoExt = localFont({
  src: "./fonts/GeistMono-latin-ext.woff2",
  variable: "--font-geist-mono-ext",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Fedora: commerce and assurance for independent AI services",
    template: "%s · Fedora",
  },
  description:
    "Fedora — commerce and assurance infrastructure for independent AI services. Discover capabilities, authorize work, verify delivery, and settle value. QDay Aevum testnet only.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const fonts = [geist, geistExt, geistMono, geistMonoExt].map((f) => f.variable).join(" ");
  return (
    <html lang="en" className={`dark ${fonts}`}>
      <body>
        <WalletProvider>{children}</WalletProvider>
      </body>
    </html>
  );
}
