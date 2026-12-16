"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function HomePage() {
  const router = useRouter();

  useEffect(() => {
    // Client-side redirect also works in the static GitHub Pages export.
    router.replace("/dashboard");
  }, [router]);

  return (
    <p className="py-24 text-center text-sm text-[#86868b]" role="status">
      Opening Today…
    </p>
  );
}
