"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

const ACTIVE_KEY = "cm_last_active";

/** A banner while the device is offline: nothing can be saved until the connection is back. */
export function OfflineBanner() {
  const online = useSyncExternalStore(
    (cb) => { window.addEventListener("online", cb); window.addEventListener("offline", cb); return () => { window.removeEventListener("online", cb); window.removeEventListener("offline", cb); }; },
    () => navigator.onLine, () => true,
  );
  if (online) return null;
  return <div role="status" className="sticky top-16 z-30 bg-warn px-4 py-2 text-center text-sm font-medium text-white print:hidden">You&apos;re offline. Nothing can be saved until the connection is back.</div>;
}

/**
 * Idle lock (security.md §2, D-163): after the clinic's idle time with no activity in any tab,
 * the screen blurs so patients' details can't be read; any touch or key brings it back. It no
 * longer signs out: a sign-in lasts 14 days (SESSION_DAYS). "Sign out" in the top bar hands
 * the device to the next person.
 */
export function IdleLock({ minutes }: { minutes: number }) {
  const [locked, setLocked] = useState(false);
  const lastWrite = useRef(0);

  useEffect(() => {
    const now = () => Date.now();
    const mark = () => {
      const t = now();
      setLocked(false);
      if (t - lastWrite.current > 5000) { lastWrite.current = t; try { localStorage.setItem(ACTIVE_KEY, String(t)); } catch { /* private mode */ } }
    };
    const last = () => { try { return Math.max(Number(localStorage.getItem(ACTIVE_KEY) ?? 0), lastWrite.current); } catch { return lastWrite.current; } };
    mark();
    const events = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
    for (const e of events) window.addEventListener(e, mark, { passive: true });
    const timer = setInterval(() => {
      setLocked((now() - last()) / 1000 >= minutes * 60);
    }, 1000);
    return () => { clearInterval(timer); for (const e of events) window.removeEventListener(e, mark); };
  }, [minutes]);

  if (!locked) return null;
  // Rendered on <body>: inside the top bar (which has a backdrop blur) "fixed inset-0" would be
  // confined to the bar and leave the page readable.
  return createPortal(
    <div role="alertdialog" aria-modal="true" aria-labelledby="idle-title" className="fixed inset-0 z-50 grid place-items-center bg-surface/70 backdrop-blur-xl print:hidden">
      <div className="mx-4 max-w-sm rounded-panel border border-line bg-surface p-6 text-center shadow-lg">
        <h2 id="idle-title" className="text-lg font-semibold">Screen hidden</h2>
        <p className="mt-1 text-ink-soft">Hidden for patients&apos; privacy. Tap or press any key to carry on.</p>
        <button type="button" autoFocus className="mt-4 rounded-control bg-pine px-5 py-2.5 font-medium text-white">Carry on</button>
      </div>
    </div>,
    document.body,
  );
}
