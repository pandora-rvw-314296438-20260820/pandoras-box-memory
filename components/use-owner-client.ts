"use client";

import { useMemo } from "react";
import { createSupabaseBrowserClient, hasSupabaseBrowserConfig } from "@/lib/supabase/client";

export function useOwnerClient() {
  return useMemo(() => {
    if (!hasSupabaseBrowserConfig()) return null;
    try { return createSupabaseBrowserClient(); } catch { return null; }
  }, []);
}
