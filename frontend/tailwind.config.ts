import type { Config } from "tailwindcss";

// Material Design 3 colour roles, read from CSS variables so light and dark
// schemes can switch (see globals.css). Seed colour: blood red #B3261E.
const role = (name: string) => `rgb(var(--md-${name}) / <alpha-value>)`;
const roles = [
  "primary", "on-primary", "primary-container", "on-primary-container",
  "secondary", "on-secondary", "secondary-container", "on-secondary-container",
  "tertiary", "on-tertiary", "tertiary-container", "on-tertiary-container",
  "success", "on-success", "success-container", "on-success-container",
  "error", "on-error", "error-container", "on-error-container",
  "surface", "on-surface", "on-surface-variant", "outline", "outline-variant",
  "surface-container-lowest", "surface-container-low", "surface-container",
  "surface-container-high", "surface-container-highest",
  "inverse-surface", "inverse-on-surface", "inverse-primary", "scrim",
];

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: Object.fromEntries(roles.map((r) => [r, role(r)])),
      fontFamily: {
        // --font-brand is set per theme (Roboto for Material 3, Plus Jakarta Sans for Crimson Night).
        // --font-bangla: the Bangla half of the font pair chosen in Settings (Noto Sans Bengali by default).
        sans: ["var(--font-brand)", "var(--font-bangla)", '"Roboto Variable"', '"Noto Sans Bengali Variable"', "system-ui", "sans-serif"],
      },
      // M3 type scale
      fontSize: {
        "display-l": ["3.5625rem", { lineHeight: "4rem", letterSpacing: "-0.25px" }],
        "display-m": ["2.8125rem", { lineHeight: "3.25rem" }],
        "display-s": ["2.25rem", { lineHeight: "2.75rem" }],
        "headline-l": ["2rem", { lineHeight: "2.5rem" }],
        "headline-m": ["1.75rem", { lineHeight: "2.25rem" }],
        "headline-s": ["1.5rem", { lineHeight: "2rem" }],
        "title-l": ["1.375rem", { lineHeight: "1.75rem" }],
        "title-m": ["1rem", { lineHeight: "1.5rem", letterSpacing: "0.009375rem", fontWeight: "500" }],
        "title-s": ["0.875rem", { lineHeight: "1.25rem", letterSpacing: "0.00625rem", fontWeight: "500" }],
        "body-l": ["1rem", { lineHeight: "1.5rem", letterSpacing: "0.03125rem" }],
        "body-m": ["0.875rem", { lineHeight: "1.25rem", letterSpacing: "0.015625rem" }],
        "body-s": ["0.75rem", { lineHeight: "1rem", letterSpacing: "0.025rem" }],
        "label-l": ["0.875rem", { lineHeight: "1.25rem", letterSpacing: "0.00625rem", fontWeight: "500" }],
        "label-m": ["0.75rem", { lineHeight: "1rem", letterSpacing: "0.03125rem", fontWeight: "500" }],
        "label-s": ["0.6875rem", { lineHeight: "1rem", letterSpacing: "0.03125rem", fontWeight: "500" }],
      },
      // M3 shape scale
      borderRadius: { xs: "var(--r-xs)", sm: "var(--r-sm)", md: "var(--r-md)", lg: "var(--r-lg)", xl: "var(--r-xl)" },
      // M3 elevation levels
      boxShadow: {
        "elev-1": "0 1px 2px 0 rgb(0 0 0 / 0.3), 0 1px 3px 1px rgb(0 0 0 / 0.15)",
        "elev-2": "0 1px 2px 0 rgb(0 0 0 / 0.3), 0 2px 6px 2px rgb(0 0 0 / 0.15)",
        "elev-3": "0 1px 3px 0 rgb(0 0 0 / 0.3), 0 4px 8px 3px rgb(0 0 0 / 0.15)",
      },
      transitionTimingFunction: { emphasized: "cubic-bezier(0.2, 0, 0, 1)" },
    },
  },
  plugins: [],
};
export default config;
