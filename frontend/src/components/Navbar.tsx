"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Activity, Camera, FileUp, LayoutDashboard, ShieldCheck } from "lucide-react";
import {
  ApiModePreference,
  checkBackendHealth,
  getApiModePreference,
  setApiModePreference,
} from "@/lib/api";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/train", label: "Live Rehab", icon: Camera },
  { href: "/onboarding", label: "Onboarding", icon: FileUp },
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
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/dashboard" className="flex items-center gap-2.5 font-bold text-slate-900">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
              <Activity className="h-5 w-5" />
            </span>
            <div className="leading-tight">
              <div className="text-base tracking-tight">KinePilot</div>
              <div className="text-[11px] font-medium text-slate-500 hidden sm:block">
                ACL Rehab Edge CV &amp; Agent
              </div>
            </div>
          </Link>

          <span className="hidden lg:inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
            <ShieldCheck className="h-3.5 w-3.5" />
            Demo Only · Not Medical Advice
          </span>
        </div>

        <nav className="flex items-center gap-1">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || (pathname === "/" && href === "/dashboard");
            return (
              <Link
                key={href}
                href={href}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "bg-teal-50 text-teal-700 border border-teal-200"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>

        <button
          type="button"
          onClick={toggleMode}
          title="Click to switch between Live FastAPI (with auto-fallback) and Demo Mock mode"
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
        >
          <span
            className={`h-2 w-2 rounded-full ${
              modePref === "mock"
                ? "bg-amber-500"
                : backendOnline
                  ? "bg-emerald-500"
                  : "bg-slate-400"
            }`}
          />
          <span className="hidden md:inline">
            {modePref === "mock"
              ? "Demo Mock"
              : backendOnline
                ? "FastAPI Live"
                : "Auto (Offline Fallback)"}
          </span>
        </button>
      </div>
    </header>
  );
}
