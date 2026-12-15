"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ApiModePreference,
  checkBackendHealth,
  getApiModePreference,
  setApiModePreference,
} from "@/lib/api";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Today" },
  { href: "/train", label: "Train" },
  { href: "/onboarding", label: "My record" },
  { href: "/clinician", label: "Clinician" },
];

export function Navbar() {
  const pathname = usePathname();
  const [modePref, setModePref] = useState<ApiModePreference>("auto");
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);

  useEffect(() => {
    const pref = getApiModePreference();
    setModePref(pref);
    checkBackendHealth().then(setBackendOnline);
  }, []);

  const toggleMode = async () => {
    const next: ApiModePreference = modePref === "auto" ? "mock" : "auto";
    setApiModePreference(next);
    setModePref(next);
    if (next === "mock") {
      setBackendOnline(false);
    } else {
      const ok = await checkBackendHealth();
      setBackendOnline(ok);
    }
    window.dispatchEvent(new Event("kinepilot-mode-change"));
  };

  return (
    <header className="bg-white border-b border-[#ddd] px-6 py-3.5">
      <div className="max-w-[1100px] mx-auto flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-4">
          <Link href="/dashboard" className="text-[20px] font-bold tracking-tight text-[#1d1d1f] m-0">
            KinePilot
          </Link>
          <span className="text-[13px] text-[#86868b]">
            ACL Rehab Adherence Coach · Simulated Demo Data · Not Medical Advice
          </span>
        </div>

        <div className="flex items-center gap-3">
          <nav className="flex items-center gap-1">
            {NAV_ITEMS.map(({ href, label }) => {
              const active = pathname === href || (pathname === "/" && href === "/dashboard");
              return (
                <Link
                  key={href}
                  href={href}
                  className={`px-3 py-1.5 rounded-[8px] text-[13px] font-medium transition-colors ${
                    active
                      ? "bg-[#1d1d1f] text-white"
                      : "text-[#555] hover:bg-[#f1f1ef] hover:text-[#1d1d1f]"
                  }`}
                >
                  {label}
                </Link>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={toggleMode}
            title="Switch between Auto (FastAPI + fallback) and Demo Mock mode"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] border border-[#ddd] bg-[#f6f6f4] text-[12px] text-[#555] hover:text-[#1d1d1f]"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                modePref === "mock"
                  ? "bg-[#d97706]"
                  : backendOnline
                    ? "bg-[#16a34a]"
                    : "bg-[#86868b]"
              }`}
            />
            <span>
              {modePref === "mock"
                ? "Mock"
                : backendOnline
                  ? "API Live"
                  : "Auto"}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
