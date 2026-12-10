/**
 * Display settings, kept in this browser (localStorage) and applied as attributes on
 * <html>, which globals.css reads:
 *   data-theme   material | crimson
 *   data-scheme  light | dark          (what is actually shown)
 *   data-night   present in night mode (true black, dimmer, warmer)
 *   data-motion  reduced               (when animations are cut down)
 *   data-effects off                   (when blood effects are hidden)
 *   data-menu    rail | sidebar | glass (desktop side menu; phones always use the dock)
 * the root font size for display size, and --font-brand / --font-bangla for the font pair.
 * The assistant's mode and "show what it does" live here too (they are per device).
 */

export type Theme = "material" | "crimson";
export type Mode = "system" | "light" | "dark" | "night";
export type Size = "s" | "m" | "l" | "xl";
export type Menu = "rail" | "sidebar" | "glass";
export type Font = "theme" | "roboto" | "jakarta" | "outfit" | "sora" | "grotesk";
/** auto: does everything · ask: asks before sending/saving · guide: points, you do it · manual: just talks */
export type BotMode = "auto" | "ask" | "guide" | "manual";

/** Font pairs: a Latin face and a Bangla face. "theme" follows the theme's own font. */
export const FONTS: Record<Exclude<Font, "theme">, { name: string; latin: string; bangla: string; href?: string }> = {
  roboto: { name: "Roboto + Noto Sans Bengali", latin: '"Roboto Variable"', bangla: '"Noto Sans Bengali Variable"' },
  jakarta: {
    name: "Plus Jakarta Sans + Noto Sans Bengali",
    latin: '"Plus Jakarta Sans"',
    bangla: '"Noto Sans Bengali Variable"',
    href: "https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap",
  },
  outfit: {
    name: "Outfit + Anek Bangla",
    latin: '"Outfit"',
    bangla: '"Anek Bangla"',
    href: "https://fonts.googleapis.com/css2?family=Outfit:wght@300..800&family=Anek+Bangla:wght@300..800&display=swap",
  },
  sora: {
    name: "Sora + Noto Sans Bengali",
    latin: '"Sora"',
    bangla: '"Noto Sans Bengali Variable"',
    href: "https://fonts.googleapis.com/css2?family=Sora:wght@300..800&display=swap",
  },
  grotesk: {
    name: "Space Grotesk + Anek Bangla",
    latin: '"Space Grotesk"',
    bangla: '"Anek Bangla"',
    href: "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@300..700&family=Anek+Bangla:wght@300..800&display=swap",
  },
};

/** Load a font pair's web fonts once (they come from Google Fonts, so they need the internet). */
export function loadFont(f: Font) {
  if (f === "theme" || typeof document === "undefined") return;
  const href = FONTS[f]?.href;
  if (!href || document.querySelector(`link[data-font="${f}"]`)) return;
  const l = document.createElement("link");
  l.rel = "stylesheet";
  l.href = href;
  l.dataset.font = f;
  document.head.appendChild(l);
}

export interface Settings {
  theme: Theme;
  mode: Mode;
  size: Size;
  motion: "full" | "reduced";
  effects: boolean;
  menu: Menu;
  /** The wide menu to go back to when a collapsed rail is expanded. */
  menuWide: "sidebar" | "glass";
  font: Font;
  botMode: BotMode;
  /** Show the assistant's cursor and steps on the page while it works. */
  botShow: boolean;
  /** The assistant's reply language: match the person, or always Bangla / English. */
  botLang: "match" | "bn" | "en";
}

export const DEFAULTS: Settings = { theme: "material", mode: "system", size: "m", motion: "full", effects: true, menu: "rail", menuWide: "sidebar", font: "theme", botMode: "ask", botShow: true, botLang: "match" };
export const SIZE_PX: Record<Size, number> = { s: 15, m: 16, l: 17.5, xl: 19 };
const KEY = "rd_settings";

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

function systemDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applySettings(s: Settings) {
  const el = document.documentElement;
  const dark = s.mode === "dark" || s.mode === "night" || (s.mode === "system" && systemDark());
  el.dataset.theme = s.theme;
  el.dataset.scheme = dark ? "dark" : "light";
  if (s.mode === "night") el.dataset.night = "";
  else delete el.dataset.night;
  if (s.motion === "reduced") el.dataset.motion = "reduced";
  else delete el.dataset.motion;
  if (!s.effects) el.dataset.effects = "off";
  else delete el.dataset.effects;
  el.dataset.menu = s.menu;
  el.style.fontSize = `${SIZE_PX[s.size] ?? 16}px`;
  const f = s.font !== "theme" ? FONTS[s.font] : undefined;
  if (f) {
    loadFont(s.font);
    el.style.setProperty("--font-brand", f.latin);
    el.style.setProperty("--font-bangla", f.bangla);
  } else {
    el.style.removeProperty("--font-brand");
    el.style.removeProperty("--font-bangla");
  }
  // Defer theme-color read to next frame so View Transition capture never forces sync layout.
  requestAnimationFrame(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && document.body) {
      meta.setAttribute("content", getComputedStyle(document.body).backgroundColor);
    }
  });
}

let switchTimer: number | undefined;

/**
 * Save and apply. Desktop uses a radial View Transition from the click coordinates;
 * mobile/coarse-pointer devices use a lightweight color fade to avoid raster lag.
 */
export function saveSettings(next: Settings, from?: { x: number; y: number }) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: applies for this visit only */
  }
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  const calm = next.motion === "reduced" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const mobile = window.matchMedia("(max-width: 767px), (pointer: coarse)").matches;
  // Tell the page only once the new look is applied, so switches read the right state.
  const announce = () => window.dispatchEvent(new CustomEvent("rd:settings", { detail: next }));
  if (from && doc.startViewTransition && !calm && !mobile) {
    const el = document.documentElement;
    const radius = Math.hypot(
      Math.max(from.x, window.innerWidth - from.x),
      Math.max(from.y, window.innerHeight - from.y),
    );
    el.style.setProperty("--vt-x", `${from.x}px`);
    el.style.setProperty("--vt-y", `${from.y}px`);
    el.style.setProperty("--vt-r", `${Math.ceil(radius)}px`);
    doc.startViewTransition(() => {
      applySettings(next);
      announce();
    });
  } else {
    const el = document.documentElement;
    if (!calm) {
      el.dataset.switching = "";
      window.clearTimeout(switchTimer);
      switchTimer = window.setTimeout(() => delete el.dataset.switching, 240);
    }
    applySettings(next);
    announce();
  }
}

/** Runs in <head> before the first paint, so the page never flashes the wrong theme. */
export const BOOT_SCRIPT = `(function(){try{var s=Object.assign(${JSON.stringify(DEFAULTS)},JSON.parse(localStorage.getItem("${KEY}")||"{}"));var e=document.documentElement;var d=s.mode==="dark"||s.mode==="night"||(s.mode==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);e.dataset.theme=s.theme;e.dataset.scheme=d?"dark":"light";if(s.mode==="night")e.dataset.night="";if(s.motion==="reduced")e.dataset.motion="reduced";if(!s.effects)e.dataset.effects="off";e.dataset.menu=s.menu;e.style.fontSize=(${JSON.stringify(SIZE_PX)}[s.size]||16)+"px";var F=${JSON.stringify(FONTS)}[s.font];if(F){e.style.setProperty("--font-brand",F.latin);e.style.setProperty("--font-bangla",F.bangla);if(F.href){var l=document.createElement("link");l.rel="stylesheet";l.href=F.href;l.setAttribute("data-font",s.font);document.head.appendChild(l);}}}catch(_){document.documentElement.dataset.scheme=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}})();`;
