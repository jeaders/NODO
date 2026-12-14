import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "NODO — Tutti i file in un unico dispositivo. Collega tutti i tuoi PC.",
  description:
    "Tutti i file in un unico dispositivo: collega tutti i tuoi PC, condividi file veri e controlla lo schermo remoto con mouse e tastiera reali. Senza cloud, senza account.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="it">
      <body className="bg-slate-100 text-slate-900 antialiased">{children}</body>
    </html>
  );
}
