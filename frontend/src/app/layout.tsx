import type { Metadata } from "next";
import "./globals.css";
import { Navbar } from "@/components/Navbar";

export const metadata: Metadata = {
  title: "KinePilot · AI ACL Rehabilitation Coach",
  description:
    "Edge computer vision (3D MediaPipe) + deterministic safety guardrails + LangGraph multimodal planning agent for ACL rehabilitation adherence.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
        <Navbar />
        <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {children}
        </main>
        <footer className="border-t border-slate-200 bg-white py-3 text-center text-xs text-slate-500">
          KinePilot Prototype · Simulated records &amp; volunteers only · Not a medical device or clinical advice.
        </footer>
      </body>
    </html>
  );
}
