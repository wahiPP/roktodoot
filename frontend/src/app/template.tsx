"use client";

import { useState } from "react";

/**
 * Re-mounted on every navigation, so each page fades and slides in.
 * The animation class is removed when it ends: a transformed parent would
 * otherwise pin fixed elements (the FAB, snackbars) to the page instead of the screen.
 */
export default function Template({ children }: { children: React.ReactNode }) {
  const [done, setDone] = useState(false);
  return (
    <>
    <span aria-hidden className="route-bar" />
    <div
      className={done ? undefined : "anim-enter"}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setDone(true);
      }}
    >
      {children}
    </div>
    </>
  );
}
