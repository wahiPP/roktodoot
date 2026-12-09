"use client";

import { useId, useMemo } from "react";

const DROP = "M50 4 C50 4 12 52 12 76 a38 38 0 0 0 76 0 C88 52 50 4 50 4 Z";

/**
 * A blood drop that fills up with a moving wave and rising bubbles.
 * `level` is how full it is (0 to 100); the fill animates up to it.
 */
export function BloodDrop({
  size = 120,
  level = 72,
  className = "",
}: {
  size?: number;
  level?: number;
  className?: string;
}) {
  const id = useId().replace(/:/g, "");
  const top = 118 - (level / 100) * 110;
  return (
    <svg
      viewBox="0 0 100 120"
      width={size}
      height={size * 1.2}
      className={`drop-float ${className}`}
      aria-hidden
    >
      <defs>
        <clipPath id={`c${id}`}>
          <path d={DROP} />
        </clipPath>
        <linearGradient id={`g${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#E5484D" />
          <stop offset="1" stopColor="#8C1D18" />
        </linearGradient>
      </defs>
      <path
        d={DROP}
        fill="rgb(var(--md-surface-container-lowest))"
        stroke="#B3261E"
        strokeWidth="3"
      />
      <g clipPath={`url(#c${id})`}>
        <g
          className="drop-fill"
          style={{ ["--drop-top" as string]: `${top}px` }}
        >
          <path
            className="wave-back"
            d="M-100 8 q25 -8 50 0 t50 0 t50 0 t50 0 t50 0 t50 0 V140 H-100 Z"
            fill="#E5484D"
            opacity="0.45"
          />
          <path
            className="wave-front"
            d="M-100 10 q25 -10 50 0 t50 0 t50 0 t50 0 t50 0 t50 0 V140 H-100 Z"
            fill={`url(#g${id})`}
          />
        </g>
        {[22, 44, 64, 78].map((x, i) => (
          <circle
            key={x}
            cx={x}
            cy="116"
            r={2 + (i % 2)}
            fill="#fff"
            opacity="0.55"
            className="bubble"
            style={{ animationDelay: `${i * 0.7}s` }}
          />
        ))}
      </g>
      <path
        d="M33 60 q-6 12 -5 24"
        stroke="#fff"
        strokeWidth="5"
        strokeLinecap="round"
        fill="none"
        opacity="0.55"
      />
    </svg>
  );
}

/** Small drops that fall and splash, for hero backgrounds. */
export function FallingDrops({
  count = 9,
  className = "",
}: {
  count?: number;
  className?: string;
}) {
  const drops = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        left: `${(i * 37 + 7) % 100}%`,
        delay: `${(i * 0.83) % 5}s`,
        dur: `${4.5 + ((i * 1.7) % 3)}s`,
        size: 8 + ((i * 5) % 9),
      })),
    [count],
  );
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}
    >
      {drops.map((d, i) => (
        <svg
          key={i}
          viewBox="0 0 100 120"
          width={d.size}
          height={d.size * 1.2}
          className="falling-drop"
          style={{
            left: d.left,
            animationDelay: d.delay,
            animationDuration: d.dur,
          }}
        >
          <path d={DROP} fill="currentColor" />
        </svg>
      ))}
    </span>
  );
}

/** A heartbeat (ECG) line that draws itself across, again and again. */
export function HeartbeatLine({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 600 60"
      preserveAspectRatio="none"
      className={`h-10 w-full ${className}`}
      aria-hidden
    >
      <path
        className="ecg"
        d="M0 30 H170 l12 -4 l8 4 H230 l10 -26 l14 52 l12 -38 l8 12 H330 l10 -6 l10 6 H600"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Red blood cells drifting slowly (biconcave discs), for large decorative panels. */
export function BloodCells({
  count = 7,
  className = "",
}: {
  count?: number;
  className?: string;
}) {
  const cells = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        left: `${(i * 29 + 5) % 92}%`,
        top: `${(i * 41 + 11) % 85}%`,
        size: 34 + ((i * 13) % 40),
        delay: `${-i * 2.3}s`,
        dur: `${14 + (i % 4) * 3}s`,
      })),
    [count],
  );
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}
    >
      {cells.map((c, i) => (
        <span
          key={i}
          className="blood-cell"
          style={{
            left: c.left,
            top: c.top,
            width: c.size,
            height: c.size,
            animationDelay: c.delay,
            animationDuration: c.dur,
          }}
        />
      ))}
    </span>
  );
}
