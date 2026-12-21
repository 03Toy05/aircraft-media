"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { progressToken } from "../actions";

/** Poll only while visible. Refresh the list once at completion, or the small import
 * progress panel when its count changes. Never overlap requests on slow networks. */
export function AutoRefresh({ jobId, initial, every = 10000 }: { jobId?: string; initial?: number; every?: number }) {
  const router = useRouter();
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let delay = every;
    let previous = String(initial);
    async function poll() {
      if (stopped) return;
      if (!document.hidden) {
        try {
          const token = await progressToken(jobId);
          if (stopped) return;
          if (token === "done" || (jobId && previous !== token)) router.refresh();
          if (token === "done") return;
          previous = token;
          delay = every;
        } catch {
          delay = Math.min(60000, delay * 2);
        }
      }
      if (!stopped) timer = setTimeout(poll, delay);
    }
    timer = setTimeout(poll, delay);
    return () => { stopped = true; clearTimeout(timer); };
  }, [router, every, jobId, initial]);
  return null;
}
