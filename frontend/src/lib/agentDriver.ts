/**
 * Agent driver: lets the chat assistant use the website in front of the person.
 *
 * 1. snapshot() lists what is on screen (buttons, links, fields, choices) with their labels
 *    and values, so the assistant knows what it can press or fill in.
 * 2. runSteps() carries out the assistant's plan: a cursor glides to each control, a ring
 *    highlights it, text is typed letter by letter, choices are picked and buttons pressed,
 *    with a caption saying what is happening. The page's own handlers do the real work,
 *    so every check and message the page normally shows still applies.
 *
 * Controls can be named for the assistant with data-agent="request.phone"; anything inside
 * [data-agent-ignore] (the chat window, the cursor itself) is never touched.
 */

import { otherLanguage } from "./i18n";
import { loadSettings, saveSettings } from "./settings";

export type StepOp = "navigate" | "click" | "fill" | "select" | "check" | "pick" | "scroll" | "back" | "expect" | "wait" | "setting";

export interface UIStep {
  op: StepOp;
  target?: string | null; // "#e3" (snapshot id), "@request.phone" (data-agent) or label text
  value?: string | null;
  href?: string | null;
  lat?: number | null;
  lng?: number | null;
  say?: string;
  optional?: boolean;
  if_missing?: string | null;
  timeout?: number | null;
}

export interface PageEl {
  id: string;
  kind: string;
  label: string;
  alt?: string;
  value?: string;
  checked?: boolean;
  options?: string[];
  href?: string;
  agent?: string;
}

export interface PageInfo {
  path: string;
  title: string;
  elements: PageEl[];
}

export type StepStatus = "todo" | "doing" | "done" | "skipped" | "failed";

// ------------------------------------------------------------------ reading the page

const CONTROLS = 'a[href], button, input, textarea, select, [role="switch"], [role="radio"], [role="checkbox"], [role="tab"]';
const MAX = 150;

const clean = (s: string | null | undefined, n = 120) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[−–]/g, "-")
    .replace(/[“”"'‘’()[\]{}.,!?;:।]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function ignored(el: Element) {
  return !!el.closest("[data-agent-ignore]");
}

function visible(el: Element): boolean {
  if (ignored(el)) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  const st = getComputedStyle(el);
  return st.visibility !== "hidden" && st.display !== "none" && el.getClientRects().length > 0;
}

function labelOf(el: Element): string {
  const h = el as HTMLElement;
  const aria = h.getAttribute("aria-label");
  if (aria) return clean(aria);
  const by = h.getAttribute("aria-labelledby");
  if (by) {
    const t = by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    if (t.trim()) return clean(t);
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const l = el.labels?.[0]?.textContent || el.closest("label")?.textContent;
    if (l?.trim()) return clean(l);
    if ("placeholder" in el && el.placeholder?.trim()) return clean(el.placeholder);
  }
  const text = h.innerText || h.textContent || "";
  if (text.trim()) return clean(text);
  return clean(h.getAttribute("title") || h.getAttribute("name") || (el as HTMLInputElement).value || "");
}

/** The container of a set of choices (a fieldset of radio inputs, or a role="radiogroup"). */
function groupOf(el: Element): Element {
  return el.closest('fieldset, [role="radiogroup"]') ?? el.parentElement ?? el;
}

function groupLabel(g: Element): string {
  const legend = g.querySelector("legend");
  if (legend?.textContent?.trim()) return clean(legend.textContent);
  return clean(g.getAttribute("aria-label") || g.getAttribute("data-agent") || "");
}

function choicesIn(g: Element): Element[] {
  return Array.from(g.querySelectorAll('input[type="radio"], [role="radio"]'));
}

function choiceLabel(c: Element): string {
  if (c instanceof HTMLInputElement) return c.value || labelOf(c);
  return labelOf(c);
}

function isChecked(c: Element): boolean {
  if (c instanceof HTMLInputElement) return c.checked;
  return c.getAttribute("aria-checked") === "true";
}

let seq = 0;

/** What the assistant can see and use on this page. */
export function snapshot(): PageInfo {
  document.querySelectorAll("[data-agent-id]").forEach((e) => e.removeAttribute("data-agent-id"));
  seq = 0;
  const out: PageEl[] = [];
  const seenGroups = new Set<Element>();
  const add = (el: Element, item: Omit<PageEl, "id">) => {
    if (out.length >= MAX) return;
    const id = `e${++seq}`;
    el.setAttribute("data-agent-id", id);
    const alt = otherLanguage(item.label);
    out.push({ id, ...item, ...(alt ? { alt } : {}) });
  };

  for (const el of Array.from(document.querySelectorAll(CONTROLS))) {
    if (out.length >= MAX) break;
    if (ignored(el)) continue;
    const agent = el.getAttribute("data-agent") ?? undefined;
    const role = el.getAttribute("role");

    // A set of choices: one entry for the set, plus each button-like choice on its own.
    if ((el instanceof HTMLInputElement && el.type === "radio") || role === "radio") {
      const g = groupOf(el);
      if (!seenGroups.has(g)) {
        seenGroups.add(g);
        const cs = choicesIn(g);
        const on = cs.find(isChecked);
        if (cs.some(visibleOrLabelled))
          add(g, {
            kind: "radiogroup",
            label: groupLabel(g),
            options: cs.map(choiceLabel).slice(0, 40),
            value: on ? choiceLabel(on) : undefined,
            agent: g.getAttribute("data-agent") ?? undefined,
          });
      }
      if (role === "radio" && visible(el)) add(el, { kind: "radio", label: labelOf(el), checked: isChecked(el), agent });
      continue;
    }
    if (!visible(el)) continue;

    if (el instanceof HTMLAnchorElement) {
      let href = el.getAttribute("href") || "";
      try {
        const u = new URL(el.href);
        if (u.origin === location.origin) href = u.pathname + u.search;
      } catch {
        /* keep as written */
      }
      add(el, { kind: "link", label: labelOf(el), href, agent });
    } else if (el instanceof HTMLSelectElement) {
      add(el, {
        kind: "select",
        label: labelOf(el),
        value: el.selectedOptions[0]?.text,
        options: Array.from(el.options)
          .slice(0, 40)
          .map((o) => `${o.value}=${clean(o.text, 60)}`),
        agent,
      });
    } else if (el instanceof HTMLTextAreaElement) {
      add(el, { kind: "textarea", label: labelOf(el), value: clean(el.value, 200), agent });
    } else if (el instanceof HTMLInputElement) {
      if (el.type === "hidden" || el.type === "password") continue;
      if (el.type === "checkbox") add(el, { kind: "checkbox", label: labelOf(el), checked: el.checked, agent });
      else add(el, { kind: "input", label: labelOf(el), value: clean(el.value, 200), agent });
    } else if (role === "switch" || role === "checkbox") {
      add(el, { kind: "switch", label: labelOf(el), checked: el.getAttribute("aria-checked") === "true", agent });
    } else {
      add(el, { kind: role === "tab" ? "tab" : "button", label: labelOf(el), agent });
    }
  }
  const h1 = document.querySelector("main h1, h1");
  return { path: location.pathname + location.search, title: clean(h1?.textContent, 120), elements: out };
}

function visibleOrLabelled(c: Element): boolean {
  return visible(c) || (c instanceof HTMLInputElement && !!c.closest("label") && visible(c.closest("label")!));
}

// ------------------------------------------------------------------ finding controls

function resolveNow(target: string): Element | null {
  if (target.startsWith("#")) {
    const el = document.querySelector(`[data-agent-id="${CSS.escape(target.slice(1))}"]`);
    return el && !ignored(el) ? el : null;
  }
  if (target.startsWith("@")) {
    const all = Array.from(document.querySelectorAll(`[data-agent="${CSS.escape(target.slice(1))}"]`)).filter((e) => !ignored(e));
    return all.find(visibleOrGroup) ?? null;
  }
  // Plain words: the control whose label matches best.
  const want = norm(target);
  let best: Element | null = null;
  let bestScore = 0;
  for (const el of Array.from(document.querySelectorAll(CONTROLS))) {
    if (!visible(el)) continue;
    const l = norm(labelOf(el));
    const alt = norm(otherLanguage(labelOf(el)) ?? "");
    const s = l === want || alt === want ? 1 : l.includes(want) || (alt && alt.includes(want)) ? 0.8 : want.includes(l) && l.length > 2 ? 0.6 : 0;
    if (s > bestScore) {
      best = el;
      bestScore = s;
    }
  }
  return best;
}

function visibleOrGroup(el: Element): boolean {
  if (visible(el)) return true;
  return el.matches('fieldset, [role="radiogroup"]') && choicesIn(el).some(visibleOrLabelled);
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      rej(new DOMException("stopped", "AbortError"));
    });
  });

async function waitFor(target: string, ms: number, signal?: AbortSignal): Promise<Element | null> {
  const end = Date.now() + ms;
  for (;;) {
    const el = resolveNow(target);
    if (el) return el;
    if (Date.now() > end) return null;
    await sleep(120, signal);
  }
}

// ------------------------------------------------------------------ the visible cursor

const reduced = () => document.documentElement.dataset.motion === "reduced" || matchMedia("(prefers-reduced-motion: reduce)").matches;

class Ghost {
  layer: HTMLDivElement;
  cursor: HTMLDivElement;
  caption: HTMLDivElement;
  ring: HTMLDivElement;
  x: number;
  y: number;

  constructor() {
    this.layer = document.createElement("div");
    this.layer.className = "agent-layer";
    this.layer.setAttribute("data-agent-ignore", "");
    this.layer.setAttribute("aria-hidden", "true");
    this.ring = document.createElement("div");
    this.ring.className = "agent-ring";
    this.cursor = document.createElement("div");
    this.cursor.className = "agent-cursor";
    this.cursor.innerHTML =
      '<svg width="30" height="30" viewBox="0 0 24 24"><path d="M4 2.5 19.5 11l-6.6 1.7L10 19.5z" fill="rgb(var(--md-primary))" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="agent-badge"><svg viewBox="0 0 24 24" width="12" height="12"><path d="M12 2.5s-6 6.8-6 11.1A6 6 0 0 0 18 13.6C18 9.3 12 2.5 12 2.5z" fill="#fff"/></svg></span>';
    this.caption = document.createElement("div");
    this.caption.className = "agent-caption";
    this.layer.append(this.ring, this.cursor, this.caption);
    document.body.appendChild(this.layer);
    this.x = window.innerWidth - 60;
    this.y = window.innerHeight - 80;
    this.place();
    requestAnimationFrame(() => this.layer.classList.add("on"));
  }

  place() {
    this.cursor.style.transform = `translate(${this.x - 4}px, ${this.y - 3}px)`;
    const cx = Math.min(this.x + 26, window.innerWidth - 280);
    const cy = this.y + 30 > window.innerHeight - 60 ? this.y - 54 : this.y + 30;
    this.caption.style.transform = `translate(${Math.max(8, cx)}px, ${cy}px)`;
  }

  async moveTo(x: number, y: number) {
    const dist = Math.hypot(x - this.x, y - this.y);
    const ms = reduced() ? 0 : Math.max(260, Math.min(750, dist * 1.1));
    this.cursor.style.transitionDuration = this.caption.style.transitionDuration = `${ms}ms`;
    this.x = x;
    this.y = y;
    this.place();
    await new Promise((r) => setTimeout(r, ms + 40));
  }

  say(text: string) {
    this.caption.textContent = text;
    this.caption.classList.toggle("on", !!text);
  }

  following: Element | null = null;
  frame = 0;

  /** Ring the control, and keep the ring on it while the page scrolls or animates. */
  highlight(el: Element | null) {
    cancelAnimationFrame(this.frame);
    this.following = el;
    if (!el) {
      this.ring.classList.remove("on");
      return;
    }
    const box = el.matches("fieldset") ? el : el.closest("label") && el instanceof HTMLInputElement && el.type !== "checkbox" ? el.closest("label")! : el;
    const pad = 6;
    const track = () => {
      if (this.following !== el) return;
      const r = box.getBoundingClientRect();
      this.ring.style.transform = `translate(${r.left - pad}px, ${r.top - pad}px)`;
      this.ring.style.width = `${r.width + pad * 2}px`;
      this.ring.style.height = `${r.height + pad * 2}px`;
      this.frame = requestAnimationFrame(track);
    };
    track();
    this.ring.classList.remove("on");
    void this.ring.offsetWidth; // restart the pulse
    this.ring.classList.add("on");
  }

  async click() {
    const dot = document.createElement("span");
    dot.className = "agent-ripple";
    dot.style.left = `${this.x}px`;
    dot.style.top = `${this.y}px`;
    this.layer.appendChild(dot);
    this.cursor.classList.add("press");
    setTimeout(() => this.cursor.classList.remove("press"), 160);
    setTimeout(() => dot.remove(), 700);
    await new Promise((r) => setTimeout(r, reduced() ? 60 : 220));
  }

  /** Guide style: the cursor bounces to say "your turn". */
  guide(on: boolean) {
    this.cursor.classList.toggle("guide", on);
    this.caption.classList.toggle("guide", on);
  }

  done() {
    cancelAnimationFrame(this.frame);
    this.following = null;
    this.layer.classList.remove("on");
    setTimeout(() => this.layer.remove(), 400);
  }
}

// ------------------------------------------------------------------ acting on controls

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

async function bringIntoView(el: Element, signal?: AbortSignal) {
  const r = el.getBoundingClientRect();
  if (r.top < 70 || r.bottom > window.innerHeight - 110) {
    el.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
    await sleep(reduced() ? 50 : 420, signal);
  }
}

/** Where the cursor points for this control (the visible label of a hidden radio, say). */
function pointOf(el: Element): { x: number; y: number } {
  const box = el instanceof HTMLInputElement && el.type === "radio" && el.closest("label") ? el.closest("label")! : el;
  const r = box.getBoundingClientRect();
  return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 };
}

async function point(g: Ghost, el: Element, signal?: AbortSignal) {
  await bringIntoView(el, signal);
  const p = pointOf(el);
  g.highlight(el);
  await g.moveTo(p.x, p.y);
}

async function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string, signal?: AbortSignal, instant = false) {
  el.focus({ preventScroll: true });
  if (el.value === value) return;
  const whole = el instanceof HTMLInputElement && ["date", "datetime-local", "time", "month", "week", "color", "range"].includes(el.type);
  if (whole || instant || reduced() || !value) {
    setNativeValue(el, value);
    return;
  }
  setNativeValue(el, "");
  const per = Math.max(18, Math.min(60, 1100 / value.length));
  for (let i = 1; i <= value.length; i++) {
    setNativeValue(el, value.slice(0, i));
    await sleep(per, signal);
  }
}

function matchChoice(cs: Element[], value: string): Element | undefined {
  const v = norm(value);
  return (
    cs.find((c) => norm(choiceLabel(c)) === v || (c instanceof HTMLInputElement && norm(c.value) === v) || norm(c.getAttribute("data-agent")?.split(".").pop() ?? "") === v) ??
    cs.find((c) => norm(choiceLabel(c)).includes(v))
  );
}

function matchOption(sel: HTMLSelectElement, value: string): HTMLOptionElement | undefined {
  const v = norm(value);
  const opts = Array.from(sel.options);
  return opts.find((o) => o.value === value || norm(o.text) === v) ?? opts.find((o) => o.value && norm(o.text).includes(v)) ?? opts.find((o) => o.value && v.includes(norm(o.text)));
}

function samePlace(href: string): boolean {
  const want = new URL(href, location.origin);
  if (want.pathname !== location.pathname) return false;
  return !want.search || want.search === location.search;
}

async function waitForPath(test: () => boolean, ms: number, signal?: AbortSignal) {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) return false;
    await sleep(120, signal);
  }
  return true;
}

export interface RunResult {
  ok: boolean;
  failedAt?: number;
  reason?: "missing" | "no_option" | "timeout" | "stopped";
  target?: string;
}

/** show: cursor, highlight, typing · quiet: no cursor, instant · guide: point, the person does it. */
export type RunStyle = "show" | "quiet" | "guide";

/** Lets the chat press "Do it for me" while the guide is waiting for the person. */
export interface RunControl {
  doIt?: () => void;
}

/** A cursor that draws nothing, for quiet runs. */
class Quiet {
  async moveTo() {}
  say() {}
  highlight() {}
  async click() {}
  guide() {}
  done() {}
}
type Pointer = Ghost | Quiet;

const SETTING_KEYS = new Set(["botMode", "botShow", "botLang", "font", "theme", "mode", "menu", "size", "motion", "effects"]);

function guideSay(st: UIStep, el: Element, bn: boolean): string {
  const v = st.value ?? "";
  const name = labelOf(el).replace(/[\s?.:!।]+$/, "").slice(0, 40);
  switch (st.op) {
    case "fill":
      return v ? (bn ? `এখানে লিখুন: “${v}”` : `Type “${v}” here`) : bn ? "এই ঘরটি খালি রাখুন" : "Leave this empty";
    case "select":
      return bn ? `${v} বেছে নিন` : `Choose ${v}`;
    case "check":
      return st.value === "false" ? (bn ? "এটি বন্ধ করুন" : "Turn this off") : bn ? "এখানে টিক দিন / চালু করুন" : "Tick or turn this on";
    case "pick":
      return bn ? "মানচিত্রে আপনার এলাকায় চাপুন" : "Tap your area on the map";
    default:
      return bn ? `এখানে চাপুন: ${name}` : `Tap here: ${name}`;
  }
}

/** Wait for the person to do the step themselves, or for "Do it for me". */
function waitForPerson(st: UIStep, el: Element, control: RunControl | undefined, signal?: AbortSignal): Promise<"person" | "me"> {
  return new Promise((resolve, reject) => {
    const cleanups: (() => void)[] = [];
    const finish = (how: "person" | "me") => {
      cleanups.forEach((c) => c());
      if (control) control.doIt = undefined;
      setTimeout(() => resolve(how), how === "person" ? 350 : 0);
    };
    const on = (t: EventTarget, type: string, fn: (e: Event) => void, capture = false) => {
      t.addEventListener(type, fn, capture);
      cleanups.push(() => t.removeEventListener(type, fn, capture));
    };
    if (control) control.doIt = () => finish("me");
    signal?.addEventListener("abort", () => {
      cleanups.forEach((c) => c());
      reject(new DOMException("stopped", "AbortError"));
    });
    const startPath = location.pathname + location.search;
    const timer = setInterval(() => {
      if (st.op === "check") {
        const now = el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true";
        if (now === (st.value !== "false")) finish("person");
      } else if (st.op === "fill" && (el as HTMLInputElement).value?.trim() === (st.value ?? "").trim() && (st.value ?? "") !== "") {
        finish("person");
      } else if (location.pathname + location.search !== startPath) {
        finish("person"); // they went where we pointed
      }
    }, 250);
    cleanups.push(() => clearInterval(timer));
    if (st.op === "click" || st.op === "navigate") on(document, "click", (e) => el.contains(e.target as Node) && finish("person"), true);
    if (st.op === "fill") on(el, "change", () => (el as HTMLInputElement).value.trim() && finish("person"));
    if (st.op === "select") on(el.matches("select") ? el : groupOf(el), "change", () => finish("person"));
    if (st.op === "select" && !el.matches("select")) on(el, "click", (e) => (e.target as Element).closest('[role="radio"]') && finish("person"));
    if (st.op === "pick") on(window, "rd:map-picked", () => finish("person"));
  });
}

/**
 * Carry out the steps on screen. onStep reports progress for the chat's step list.
 * navigate(href) should do a client-side route change (Next.js router.push).
 */
export async function runSteps(
  steps: UIStep[],
  opts: {
    navigate: (href: string) => void;
    onStep: (i: number, status: StepStatus, say?: string) => void;
    signal?: AbortSignal;
    style?: RunStyle;
    lang?: "en" | "bn";
    control?: RunControl;
    /** Guide style: the step now waits for the person (true) or not (false). */
    onWait?: (waiting: boolean, say: string) => void;
  },
): Promise<RunResult> {
  const { navigate, onStep, signal, control, onWait } = opts;
  const style: RunStyle = opts.style ?? "show";
  const quiet = style === "quiet";
  const bn = opts.lang === "bn";
  const g: Pointer = quiet ? new Quiet() : new Ghost();
  const pause = (ms: number) => sleep(quiet ? Math.min(ms, 60) : ms, signal);
  const show = async (el: Element) => {
    if (!quiet) await point(g as Ghost, el, signal);
  };

  /** Guide style: point at it and wait. True when the person did it themselves. */
  const byPerson = async (st: UIStep, el: Element, pointAt: Element = el): Promise<boolean> => {
    if (style !== "guide") return false;
    await show(pointAt);
    const say = guideSay(st, el, bn);
    g.say(say);
    g.guide(true);
    onWait?.(true, say);
    const how = await Promise.race([
      waitForPerson(st, el, control, signal),
      sleep(180000, signal).then(() => {
        throw new DOMException("timeout", "TimeoutError");
      }),
    ]);
    g.guide(false);
    onWait?.(false, st.say ?? "");
    g.say(st.say ?? "");
    return how === "person";
  };

  try {
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      if (signal?.aborted) throw new DOMException("stopped", "AbortError");
      if (st.if_missing && resolveNow(st.if_missing)) {
        onStep(i, "skipped");
        continue;
      }
      onStep(i, "doing");
      g.say(st.say ?? "");
      const wait = st.timeout ?? (st.optional ? 2500 : 8000);

      if (st.op === "setting") {
        if (st.target && SETTING_KEYS.has(st.target)) {
          const cur = loadSettings();
          const v = st.value === "true" ? true : st.value === "false" ? false : st.value;
          saveSettings({ ...cur, [st.target]: v } as typeof cur);
        }
        await pause(200);
      } else if (st.op === "navigate" && st.href) {
        if (samePlace(st.href)) {
          onStep(i, "skipped");
          continue;
        }
        // Use the menu like a person would, when the page is in it.
        const link = Array.from(document.querySelectorAll(`a[href="${CSS.escape(st.href)}"]`)).find(visible);
        if (link && (await byPerson(st, link))) {
          /* they tapped it */
        } else if (link && !quiet) {
          await show(link);
          await g.click();
          (link as HTMLElement).click();
        } else {
          await g.moveTo(window.innerWidth / 2, 120);
          navigate(st.href);
        }
        const path = new URL(st.href, location.origin).pathname;
        if (!(await waitForPath(() => location.pathname === path, 10000, signal))) return { ok: false, failedAt: i, reason: "timeout" };
        g.highlight(null);
        await pause(500);
      } else if (st.op === "scroll") {
        window.scrollBy({ top: (st.value === "up" ? -1 : 1) * window.innerHeight * 0.7, behavior: reduced() || quiet ? "auto" : "smooth" });
        await pause(600);
      } else if (st.op === "back") {
        history.back();
        await sleep(800, signal);
      } else if (st.op === "wait") {
        await pause(Math.min(Number(st.value) || 500, 5000));
      } else if (st.op === "expect") {
        const ok = st.href
          ? await waitForPath(() => location.pathname.startsWith(new URL(st.href!, location.origin).pathname), wait, signal)
          : !!(st.target && (await waitFor(st.target, wait, signal)));
        if (!ok) return { ok: false, failedAt: i, reason: "timeout" };
        if (st.target) {
          const el = resolveNow(st.target);
          if (el) await show(el);
        }
      } else {
        const el = st.target ? await waitFor(st.target, wait, signal) : null;
        if (!el) {
          if (st.optional) {
            onStep(i, "skipped");
            continue;
          }
          return { ok: false, failedAt: i, reason: "missing", target: st.target ?? undefined };
        }

        if (st.op === "pick") {
          if (!(await byPerson(st, el))) {
            await show(el);
            await g.click();
            window.dispatchEvent(new CustomEvent("rd:agent-pick", { detail: { lat: st.lat, lng: st.lng } }));
            await pause(reduced() ? 100 : 1300);
          }
        } else if (st.op === "click") {
          if (!(await byPerson(st, el))) {
            await show(el);
            await g.click();
            (el as HTMLElement).click();
            await pause(350);
          }
        } else if (st.op === "check") {
          const want = st.value !== "false";
          const now = el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true";
          if (now !== want && !(await byPerson(st, el))) {
            const again = el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true";
            await show(el);
            if (again !== want) {
              await g.click();
              (el as HTMLElement).click();
            }
          }
          await pause(350);
        } else if (st.op === "fill") {
          const done = (el as HTMLInputElement).value === (st.value ?? "");
          if (!done && !(await byPerson(st, el))) {
            await show(el);
            await g.click();
            if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) await typeInto(el, st.value ?? "", signal, quiet);
            else if (el instanceof HTMLSelectElement) {
              const o = matchOption(el, st.value ?? "");
              if (!o) return { ok: false, failedAt: i, reason: "no_option", target: st.value ?? undefined };
              setNativeValue(el, o.value);
            } else return { ok: false, failedAt: i, reason: "missing", target: st.target ?? undefined };
          }
          await pause(200);
        } else if (st.op === "select") {
          if (el instanceof HTMLSelectElement) {
            const o = matchOption(el, st.value ?? "");
            if (!o) return { ok: false, failedAt: i, reason: "no_option", target: st.value ?? undefined };
            if (el.value !== o.value && !(await byPerson(st, el))) {
              await show(el);
              await g.click();
              el.focus({ preventScroll: true });
              setNativeValue(el, o.value);
            }
          } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            if (!(await byPerson({ ...st, op: "fill" }, el))) {
              await show(el);
              await typeInto(el, st.value ?? "", signal, quiet);
            }
          } else {
            const box = el.matches('fieldset, [role="radiogroup"]') ? el : groupOf(el);
            const c = matchChoice(choicesIn(box), st.value ?? "");
            if (!c) return { ok: false, failedAt: i, reason: "no_option", target: st.value ?? undefined };
            if (!isChecked(c) && !(await byPerson(st, box, c))) {
              await show(c);
              await g.click();
              ((c instanceof HTMLInputElement && c.closest("label")) || (c as HTMLElement)).click();
            }
          }
          await pause(300);
        }
      }
      onStep(i, "done");
    }
    g.say("");
    g.highlight(null);
    await pause(250);
    return { ok: true };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return { ok: false, reason: "stopped" };
    if (e instanceof DOMException && e.name === "TimeoutError") return { ok: false, reason: "timeout" };
    throw e;
  } finally {
    g.done();
  }
}
