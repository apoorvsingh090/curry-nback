import type { Metadata, Viewport } from "next";
import { Atkinson_Hyperlegible } from "next/font/google";
import AppleStartupImages from "@/components/AppleStartupImages";
import "./globals.css";

const atkinson = Atkinson_Hyperlegible({
  subsets: ["latin"],
  weight: ["400", "700"],
  display: "swap",
  variable: "--font-atkinson",
});

const description =
  "A gentle N-back memory game designed for adults 65+. Caregiver dashboard included.";

export const metadata: Metadata = {
  title: "Curry Kitchen — Memory Training for Seniors",
  description,
  keywords: [
    "n-back",
    "memory training",
    "brain training",
    "seniors",
    "caregiver dashboard",
    "cognitive health",
    "accessibility",
  ],
  applicationName: "Curry Kitchen",
  metadataBase: new URL("https://curry-nback.vercel.app"),
  openGraph: {
    title: "Curry Kitchen — Memory Training for Seniors",
    description,
    url: "https://curry-nback.vercel.app",
    siteName: "Curry Kitchen",
    type: "website",
    locale: "en",
  },
  twitter: {
    card: "summary_large_image",
    title: "Curry Kitchen — Memory Training for Seniors",
    description,
  },
  appleWebApp: {
    capable: true,
    title: "Curry Kitchen",
    statusBarStyle: "default",
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#9A3412",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={atkinson.variable}>
      <body className="bg-cream text-ink antialiased">
        <AppleStartupImages />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "WebApplication",
              name: "Curry Kitchen",
              url: "https://curry-nback.vercel.app",
              description,
              applicationCategory: "HealthApplication",
              operatingSystem: "Any (web browser)",
              offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
              audience: { "@type": "Audience", audienceType: "Adults 65+" },
              accessibilityFeature: [
                "largeText",
                "highContrast",
                "controlsWithSound",
                "alternativeContent",
              ],
              inLanguage: "en",
            }),
          }}
        />
        {children}
      </body>
    </html>
  );
}
