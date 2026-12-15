import type { Metadata } from "next";
import "./globals.css";
import { Navbar } from "@/components/Navbar";
import { PixelPet } from "@/components/PixelPet";

export const metadata: Metadata = {
  title: "KinePilot · ACL Rehab Coaching Agent",
  description:
    "ACL rehabilitation adherence coach running 3D MediaPipe in-browser behind deterministic safety guardrails.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-1 w-full max-w-[1100px] mx-auto px-4 sm:px-6 pt-6 pb-28">{/* pb clears the pet */}
          {children}
        </main>
        <PixelPet />
      </body>
    </html>
  );
}
