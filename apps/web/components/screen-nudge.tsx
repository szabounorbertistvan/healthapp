"use client";

import { useEffect, useReducer } from "react";

/** How long after an answer finished arriving the page is asked to look again. */
export const NUDGE_DELAYS_MS = [100, 600, 2000];

/**
 * Renders nothing; finishes a page React left half-shown.
 *
 * After a save the new page arrives inside the server action's own answer.
 * About one time in twenty React 19.2 shows none of it: the transition keeps
 * waiting for a chunk that has already arrived, so the old screen and the
 * disabled button stay up over a save that worked. Any React update makes it
 * look again (typing one letter was enough), so each finished same-origin
 * fetch is followed by a few empty ones. Nothing is fetched and nothing else
 * re-renders. Mounted once, in the root layout, because every screen that
 * saves has the problem. Measured in docs/PERFORMANCE.md, 2026-12-28.
 */
export function ScreenNudge() {
  const [, nudge] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (typeof PerformanceObserver === "undefined") return;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const observer = new PerformanceObserver((list) => {
      const answered = list.getEntries().some(
        (e) => (e as PerformanceResourceTiming).initiatorType === "fetch" && e.name.startsWith(window.location.origin),
      );
      if (!answered) return;
      // the latest answer restarts the series, so a burst costs one
      timers.forEach(clearTimeout);
      timers = NUDGE_DELAYS_MS.map((ms) => setTimeout(nudge, ms));
    });
    observer.observe({ type: "resource" });
    return () => {
      observer.disconnect();
      timers.forEach(clearTimeout);
    };
  }, []);

  return null;
}
