import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "OpenPay Dashboard", description: "Open-source payment gateway — merchant dashboard" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
