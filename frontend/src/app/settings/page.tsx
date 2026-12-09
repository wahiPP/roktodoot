"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Icon, type IconName } from "@/components/Icon";
import { Button, Card, PageTitle, Snackbar, Switch, TextField } from "@/components/md";
import { useAuth, useLang } from "@/components/Providers";
import { api, ApiError } from "@/lib/api";
import { DEFAULTS, FONTS, loadFont, loadSettings, saveSettings, type BotMode, type Font, type Menu, type Mode, type Settings, type Size, type Theme } from "@/lib/settings";
import { supabase } from "@/lib/supabase";

const THEMES: { id: Theme; name: string; bn: string; about: string; aboutBn: string; swatches: string[]; hero: string; card: string; radius: number; font: string }[] = [
  {
    id: "material",
    name: "Material 3",
    bn: "ম্যাটেরিয়াল ৩",
    about: "Google's Material You: soft tones, familiar Android feel.",
    aboutBn: "গুগলের ম্যাটেরিয়াল ইউ: নরম রং, চেনা অ্যান্ড্রয়েড অনুভূতি।",
    swatches: ["#B3261E", "#FFDAD5", "#775652", "#FFF8F7"],
    hero: "#FFDAD5",
    card: "#FFF0EE",
    radius: 12,
    font: '"Roboto Variable", sans-serif',
  },
  {
    id: "crimson",
    name: "Crimson Night",
    bn: "ক্রিমসন নাইট",
    about: "Deep wine panels, a bold crimson and rounder cards.",
    aboutBn: "গাঢ় ওয়াইন প্যানেল, উজ্জ্বল লাল আর গোলাকার কার্ড।",
    swatches: ["#C8102E", "#1A0D10", "#FDECEF", "#FBF7F5"],
    hero: "#1A0D10",
    card: "#FFFFFF",
    radius: 18,
    font: '"Plus Jakarta Sans", sans-serif',
  },
];

const MODES: { id: Mode; icon: IconName; en: string; bn: string }[] = [
  { id: "system", icon: "contrast", en: "System", bn: "সিস্টেম" },
  { id: "light", icon: "light_mode", en: "Light", bn: "লাইট" },
  { id: "dark", icon: "dark_mode", en: "Dark", bn: "ডার্ক" },
  { id: "night", icon: "night", en: "Night", bn: "নাইট" },
];

const SIZES: { id: Size; en: string; bn: string; px: number }[] = [
  { id: "s", en: "Small", bn: "ছোট", px: 15 },
  { id: "m", en: "Default", bn: "সাধারণ", px: 16 },
  { id: "l", en: "Large", bn: "বড়", px: 18 },
  { id: "xl", en: "Extra large", bn: "অনেক বড়", px: 20 },
];

const BOT_MODES: { id: BotMode; en: string; bn: string; icon: IconName; about: string; aboutBn: string }[] = [
  { id: "auto", en: "Auto", bn: "অটো", icon: "sparkle", about: "Does everything for you, start to finish, without stopping to ask. It only asks for your consent when you become a donor.", aboutBn: "শুরু থেকে শেষ পর্যন্ত সব নিজে করে, মাঝে জিজ্ঞেস করে না। শুধু রক্তদাতা হওয়ার সময় আপনার সম্মতি নেয়।" },
  { id: "ask", en: "Ask first", bn: "আগে জিজ্ঞেস", icon: "forum", about: "Fills in forms and presses buttons for you, but asks before it sends or saves anything.", aboutBn: "ফর্ম পূরণ করে, বোতাম চাপে, কিন্তু কিছু পাঠানো বা সংরক্ষণের আগে জিজ্ঞেস করে।" },
  { id: "guide", en: "Guide me", bn: "দেখিয়ে দাও", icon: "my_location", about: "Points at what to tap and tells you what to type. You do it yourself, or tap “Do it for me”.", aboutBn: "কোথায় চাপবেন আর কী লিখবেন দেখিয়ে দেয়। আপনি নিজে করবেন, অথবা “আমার হয়ে করো” চাপবেন।" },
  { id: "manual", en: "Manual", bn: "ম্যানুয়াল", icon: "person", about: "Only answers and gives you links. It never touches the website.", aboutBn: "শুধু উত্তর আর লিংক দেয়। ওয়েবসাইটে কিছু করে না।" },
];

const FONT_CHOICES: { id: Font; about: string; aboutBn: string }[] = [
  { id: "theme", about: "Follows the theme: Roboto for Material 3, Plus Jakarta Sans for Crimson Night", aboutBn: "থিম অনুযায়ী: ম্যাটেরিয়াল ৩-এ রোবোটো, ক্রিমসন নাইটে প্লাস জাকার্তা" },
  { id: "roboto", about: "Clear and familiar. Works offline.", aboutBn: "পরিষ্কার, চেনা। ইন্টারনেট ছাড়াও চলে।" },
  { id: "jakarta", about: "Friendly and modern", aboutBn: "বন্ধুসুলভ, আধুনিক" },
  { id: "outfit", about: "Round and soft, with a matching Bangla", aboutBn: "গোলগাল, নরম; সাথে মানানসই বাংলা" },
  { id: "sora", about: "Wide and techy", aboutBn: "চওড়া, প্রযুক্তিময়" },
  { id: "grotesk", about: "Bold and quirky, with a matching Bangla", aboutBn: "সাহসী, একটু ভিন্ন; সাথে মানানসই বাংলা" },
];

const MENUS: { id: Menu; name: string; bn: string; about: string; aboutBn: string }[] = [
  { id: "rail", name: "Floating rail", bn: "ভাসমান রেল", about: "Slim icon menu on its own rounded card. Most room for maps.", aboutBn: "গোল কার্ডে সরু আইকন মেনু। ম্যাপের জন্য সবচেয়ে বেশি জায়গা।" },
  { id: "sidebar", name: "Sidebar", bn: "সাইডবার", about: "Wide menu with names and sections. Crimson Night makes it a glowing wine panel.", aboutBn: "নাম আর ভাগসহ চওড়া মেনু। ক্রিমসন নাইটে জ্বলজ্বলে ওয়াইন প্যানেল।" },
  { id: "glass", name: "Frosted glass", bn: "ফ্রস্টেড গ্লাস", about: "Wide glass menu and pages floating over soft colour.", aboutBn: "নরম রঙের ওপর ভাসমান কাচের মেনু আর পাতা।" },
];

/** A tiny drawing of each menu style. */
function MenuPreview({ id }: { id: Menu }) {
  const glass = id === "glass";
  const wide = id !== "rail";
  const panel = glass ? "rgb(255 255 255 / 0.55)" : "rgb(var(--md-surface-container-lowest))";
  return (
    <div
      aria-hidden
      className="relative flex h-32 gap-2 overflow-hidden rounded-[18px] p-2"
      style={{
        background: glass
          ? "radial-gradient(circle at 15% 20%, rgb(var(--md-primary) / .65), transparent 45%), radial-gradient(circle at 85% 40%, rgb(var(--md-tertiary) / .55), transparent 45%), rgb(var(--md-surface-container))"
          : "rgb(var(--md-surface-container))",
      }}
    >
      <div className="flex flex-col gap-1.5 rounded-[14px] p-2 shadow-sm" style={{ width: wide ? 78 : 30, background: panel, backdropFilter: glass ? "blur(8px)" : undefined }}>
        <span className="mb-1 h-3.5 w-3.5 self-center rounded-[5px] bg-primary" style={{ alignSelf: wide ? "flex-start" : "center" }} />
        {[0, 1, 2, 3].map((k) => (
          <span key={k} className="flex h-3.5 items-center gap-1 rounded-full px-1" style={{ background: k === 0 ? (wide ? (glass ? "#fff" : "rgb(var(--md-primary))") : "rgb(var(--md-secondary-container))") : undefined }}>
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: k === 0 && wide && !glass ? "rgb(var(--md-on-primary))" : "rgb(var(--md-on-surface-variant) / .6)" }} />
            {wide && <span className="h-1.5 flex-1 rounded-full" style={{ background: k === 0 && !glass ? "rgb(var(--md-on-primary) / .8)" : "rgb(var(--md-on-surface-variant) / .35)" }} />}
          </span>
        ))}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 rounded-[14px] p-2 shadow-sm" style={{ background: glass ? "rgb(255 255 255 / 0.6)" : "rgb(var(--md-surface))" }}>
        <span className="h-2 w-1/2 rounded-full bg-on-surface/30" />
        <span className="flex-1 rounded-[10px]" style={{ background: "rgb(var(--md-primary-container) / .7)" }} />
        <span className="flex gap-1.5">
          <span className="h-5 flex-1 rounded-[8px] bg-surface-container-high" />
          <span className="h-5 flex-1 rounded-[8px] bg-surface-container-high" />
        </span>
      </div>
    </div>
  );
}

function Section({ icon, title, hint, children }: { icon: IconName; title: string; hint?: string; children: ReactNode }) {
  return (
    <Card variant="outlined" className="overflow-hidden p-5 sm:p-6">
      <div className="mb-4 flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-primary-container text-on-primary-container">
          <Icon name={icon} size={22} />
        </span>
        <div>
          <h2 className="text-title-l text-on-surface">{title}</h2>
          {hint && <p className="text-body-m text-on-surface-variant">{hint}</p>}
        </div>
      </div>
      {children}
    </Card>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 border-t border-outline-variant/60 py-4 first:border-t-0 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <p className="text-title-m text-on-surface">{title}</p>
        {hint && <p className="text-body-m text-on-surface-variant">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** One-of-many picker with a highlight that slides to the chosen option. */
function Segmented<T extends string>({
  value,
  options,
  onPick,
  label,
  agent,
}: {
  value: T;
  options: { id: T; label: string; icon?: IconName }[];
  onPick: (id: T, e: MouseEvent) => void;
  label: string;
  /** Names the options for the assistant ("settings.mode" gives "settings.mode.dark"...). */
  agent?: string;
}) {
  const i = Math.max(0, options.findIndex((o) => o.id === value));
  return (
    <div role="radiogroup" aria-label={label} className="relative grid rounded-full border border-outline bg-surface p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      <span
        aria-hidden
        className="seg-thumb absolute inset-y-1 left-1 rounded-full bg-secondary-container shadow-elev-1"
        style={{ width: `calc((100% - 8px) / ${options.length})`, transform: `translateX(${i * 100}%)` }}
      />
      {options.map((o) => (
        <button
          key={o.id}
          role="radio"
          data-agent={agent ? `${agent}.${o.id}` : undefined}
          aria-checked={o.id === value}
          onClick={(e) => onPick(o.id, e)}
          className={`state-layer relative flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1.5 text-label-l transition-colors sm:flex-row sm:gap-2 ${
            o.id === value ? "text-on-secondary-container" : "text-on-surface-variant"
          }`}
        >
          {o.icon && <Icon name={o.icon} size={20} />}
          <span className="truncate">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Name, phone (with verification), email alerts, password and security, sign out. */
function AccountSection() {
  const { user, refresh, signOut } = useAuth();
  const { lang } = useLang();
  const router = useRouter();
  const bn = lang === "bn";
  const [name, setName] = useState(user?.name ?? "");
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const google = !!supabase();

  useEffect(() => {
    setName(user?.name ?? "");
    setPhone(user?.phone ?? "");
  }, [user?.name, user?.phone]);

  if (!user) return null;
  const changed = name.trim() !== (user.name ?? "") || phone.trim() !== (user.phone ?? "");
  const initials = (user.name || user.email).split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const since = user.created_at ? new Date(user.created_at).toLocaleDateString(bn ? "bn-BD" : "en-GB", { month: "long", year: "numeric" }) : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const body: Record<string, string> = {};
      if (name.trim() !== user!.name) body.name = name.trim();
      if (phone.trim() !== (user!.phone ?? "")) body.phone = phone.trim();
      await api("/me", { method: "PATCH", body });
      await refresh();
      setMsg(bn ? "প্রোফাইল সংরক্ষণ হয়েছে।" : "Your details are saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : bn ? "সংরক্ষণ করা যায়নি" : "Could not save");
    }
    setBusy(false);
  }

  async function verify() {
    setError("");
    try {
      await api("/me/phone/verify", { method: "POST", body: { code } });
      await refresh();
      setCode("");
      setMsg(bn ? "ফোন নম্বর যাচাই হয়েছে।" : "Phone number verified.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : bn ? "ভুল কোড" : "Wrong code");
    }
  }

  async function setAlerts(v: boolean) {
    await api("/me", { method: "PATCH", body: { email_alerts: v } });
    await refresh();
    setMsg(v ? (bn ? "ইমেইলে বার্তা চালু।" : "Email alerts on.") : bn ? "ইমেইলে বার্তা বন্ধ। অ্যাপে বার্তা আসবে।" : "Email alerts off. You'll still see alerts in the app.");
  }

  return (
    <Section icon="person" title={bn ? "অ্যাকাউন্ট ও প্রোফাইল" : "Account and profile"}>
      <div className="flex flex-wrap items-center gap-4 rounded-lg bg-surface-container-low p-4">
        <span className="hero-avatar grid h-16 w-16 shrink-0 place-items-center rounded-full bg-primary text-title-l font-semibold text-on-primary shadow-elev-1">{initials}</span>
        <div className="min-w-0 flex-1">
          <p className="text-title-l text-on-surface">{user.name || user.email}</p>
          <p className="break-all text-body-m text-on-surface-variant">{user.email}</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-secondary-container px-2.5 py-0.5 text-label-m text-on-secondary-container">
              <Icon name={google ? "verified" : "info"} size={14} />
              {google ? (bn ? "Google দিয়ে সাইন ইন" : "Signed in with Google") : bn ? "ডেমো সাইন ইন" : "Demo sign-in"}
            </span>
            {user.is_donor && (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary-container px-2.5 py-0.5 text-label-m text-on-primary-container">
                <Icon name="bloodtype" size={14} />
                {bn ? "রক্তদাতা" : "Donor"}
              </span>
            )}
            {user.role === "admin" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-tertiary-container px-2.5 py-0.5 text-label-m text-on-tertiary-container">
                <Icon name="shield" size={14} />
                Admin
              </span>
            )}
            {since && <span className="text-label-m text-on-surface-variant">{bn ? `${since} থেকে সদস্য` : `Member since ${since}`}</span>}
          </div>
        </div>
      </div>

      <form onSubmit={save} className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField label={bn ? "নাম" : "Full name"} leadingIcon="person" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoComplete="name" />
        <TextField
          label={bn ? "মোবাইল নম্বর" : "Mobile number"}
          leadingIcon="call"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          supporting={
            user.phone && user.phone === phone.trim()
              ? user.phone_verified
                ? bn
                  ? "যাচাই করা হয়েছে"
                  : "Verified"
                : bn
                  ? "এখনো যাচাই হয়নি"
                  : "Not verified yet"
              : "01XXXXXXXXX"
          }
        />
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button type="submit" icon="check" disabled={!changed || busy}>
            {busy ? "…" : bn ? "পরিবর্তন সংরক্ষণ" : "Save changes"}
          </Button>
          {changed && (
            <Button
              variant="text"
              onClick={() => {
                setName(user.name ?? "");
                setPhone(user.phone ?? "");
              }}
            >
              {bn ? "বাতিল" : "Undo"}
            </Button>
          )}
          {error && (
            <p role="alert" className="text-body-m text-error">
              {error}
            </p>
          )}
        </div>
      </form>

      {user.phone && !user.phone_verified && (
        <div className="anim-scale mt-5 flex flex-wrap items-center gap-3 rounded-lg bg-tertiary-container p-4 text-on-tertiary-container">
          <Icon name="verified" />
          <p className="min-w-[180px] flex-1 text-body-m">
            {bn ? `${user.phone} যাচাই করুন। যাচাই করা নম্বরে পরিবার বেশি ভরসা পায়। ডেমো কোড: 123456` : `Verify ${user.phone}. Families trust verified numbers more. Demo code: 123456`}
          </p>
          <TextField label={bn ? "কোড" : "Code"} inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} labelBg="bg-tertiary-container" className="w-32" />
          <Button onClick={verify} disabled={!code.trim()}>
            {bn ? "যাচাই" : "Verify"}
          </Button>
        </div>
      )}

      <div className="mt-5">
        <Row title={bn ? "ইমেইলে বার্তা" : "Email alerts"} hint={bn ? `প্রতিটি বার্তার কপি ${user.email}-এ` : `A copy of each alert to ${user.email}`}>
          <Switch checked={user.email_alerts !== false} onChange={setAlerts} label={bn ? "ইমেইলে বার্তা" : "Email alerts"} />
        </Row>
        <Row
          title={bn ? "পাসওয়ার্ড ও নিরাপত্তা" : "Password and security"}
          hint={
            google
              ? bn
                ? "আপনি Google দিয়ে সাইন ইন করেন, তাই পাসওয়ার্ড Google-এ বদলাতে হয়।"
                : "You sign in with Google, so your password and 2-step verification are managed there."
              : bn
                ? "ডেমো সাইন ইনে পাসওয়ার্ড নেই। আসল সংস্করণে Google ব্যবহার হয়।"
                : "Demo sign-in has no password. The live app uses Google sign-in."
          }
        >
          <a
            href="https://myaccount.google.com/security"
            target="_blank"
            rel="noopener noreferrer"
            className="state-layer press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-outline px-4 text-label-l text-primary"
          >
            <Icon name="shield" size={18} />
            {bn ? "Google নিরাপত্তা" : "Google security"}
          </a>
        </Row>
        <Row title={bn ? "রক্তদাতা প্রোফাইল" : "Donor profile"} hint={user.is_donor ? (bn ? "রক্তের গ্রুপ, এলাকা, প্রস্তুতি" : "Blood group, area and readiness") : bn ? "এখনো নিবন্ধন করেননি" : "Not registered yet"}>
          <Link href="/donor" className="state-layer press inline-flex h-10 shrink-0 items-center gap-1 rounded-full px-4 text-label-l text-primary">
            {user.is_donor ? (bn ? "খুলুন" : "Open") : bn ? "নিবন্ধন" : "Register"}
            <Icon name="arrow_back" size={18} className="rotate-180" />
          </Link>
        </Row>
        <Row title={bn ? "সাইন আউট" : "Sign out"} hint={bn ? "এই ডিভাইস থেকে বের হন" : "Leave this device signed out"}>
          <Button
            variant="outlined"
            icon="logout"
            onClick={async () => {
              await signOut();
              router.push("/");
            }}
          >
            {bn ? "সাইন আউট" : "Sign out"}
          </Button>
        </Row>
      </div>
      <Snackbar message={msg} onClose={() => setMsg("")} />
    </Section>
  );
}

function SettingsPage() {
  const { user } = useAuth();
  const { lang, setLang } = useLang();
  const bn = lang === "bn";
  const [s, setS] = useState<Settings>(DEFAULTS);

  // Load every font pair so the previews show in their own font.
  useEffect(() => {
    (Object.keys(FONTS) as Font[]).forEach(loadFont);
  }, []);
  const [voice, setVoice] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    // Stay in step with changes made elsewhere (the menu's collapse button, the top bar's light/dark switch).
    const sync = () => setS(loadSettings());
    window.addEventListener("rd:settings", sync);
    return () => window.removeEventListener("rd:settings", sync);
  }, []);

  useEffect(() => {
    setS(loadSettings());
    try {
      setVoice(localStorage.getItem("rd_chat_voice") === "1");
    } catch {
      /* ignore */
    }
  }, []);

  function update(patch: Partial<Settings>, e?: MouseEvent) {
    const next = { ...s, ...patch };
    setS(next);
    saveSettings(next, e ? { x: e.clientX, y: e.clientY } : undefined);
  }

  function setVoiceOn(v: boolean) {
    setVoice(v);
    try {
      localStorage.setItem("rd_chat_voice", v ? "1" : "0");
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new CustomEvent("rd:settings"));
  }

  function clearChat() {
    try {
      sessionStorage.removeItem("rd_chat");
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new CustomEvent("rd:chat-cleared"));
    setMsg(bn ? "চ্যাটের ইতিহাস মুছে ফেলা হয়েছে।" : "Chat history cleared.");
  }

  function reset(e: MouseEvent) {
    update(DEFAULTS, e);
    setMsg(bn ? "সব সেটিংস আগের মতো করা হয়েছে।" : "Settings are back to their defaults.");
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-5 pb-12 pt-6 sm:px-8 md:px-12 md:pt-10">
      <PageTitle supporting={bn ? "এই ডিভাইসে আপনার পছন্দমতো রক্তদূত সাজান।" : "Make RoktoDoot look and feel the way you like on this device."}>
        {bn ? "সেটিংস" : "Settings"}
      </PageTitle>

      <div className="stagger grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="lg:col-span-2">
          <Section icon="palette" title={bn ? "থিম" : "Theme"} hint={bn ? "পুরো অ্যাপের রং, আকার আর অক্ষর।" : "Colours, shapes and type across the whole app."}>
            <div role="radiogroup" aria-label={bn ? "থিম" : "Theme"} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {THEMES.map((th) => {
                const on = s.theme === th.id;
                return (
                  <button
                    key={th.id}
                    role="radio"
                    data-agent={`settings.theme.${th.id}`}
                    aria-checked={on}
                    onClick={(e) => update({ theme: th.id }, e)}
                    className="theme-card state-layer relative overflow-hidden rounded-lg border border-outline-variant bg-surface-container-low p-3 text-left"
                  >
                    <div className="relative h-36 overflow-hidden p-3" style={{ background: th.id === "crimson" ? "#FBF7F5" : "#FFF8F7", borderRadius: th.radius }}>
                      <div className="flex h-full flex-col gap-2" style={{ fontFamily: th.font }}>
                        <div className="flex-1 p-3" style={{ background: th.hero, borderRadius: th.radius, color: th.id === "crimson" ? "#fff" : "#410002" }}>
                          <p className="text-[11px] opacity-80">রক্ত লাগবে?</p>
                          <p className="text-[17px] font-bold leading-tight">Find a donor</p>
                          <span className="mt-2 inline-block px-3 py-1 text-[11px] font-semibold text-white" style={{ background: th.swatches[0], borderRadius: 999 }}>
                            Find donors
                          </span>
                        </div>
                        <div className="flex gap-2">
                          {[0, 1].map((k) => (
                            <div key={k} className="flex flex-1 items-center gap-2 p-2" style={{ background: th.card, borderRadius: th.radius * 0.7, border: "1px solid #F0E4E3" }}>
                              <span className="grid h-6 w-6 place-items-center text-[10px] font-bold text-white" style={{ background: th.swatches[0], borderRadius: th.radius * 0.4 }}>
                                {k ? "B+" : "O+"}
                              </span>
                              <span className="h-2 flex-1 rounded-full" style={{ background: "#E8DCDA" }} />
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center gap-3 px-1">
                      <div className="min-w-0 flex-1">
                        <p className="text-title-m text-on-surface">{bn ? th.bn : th.name}</p>
                        <p className="text-body-s text-on-surface-variant">{bn ? th.aboutBn : th.about}</p>
                      </div>
                      <div className="flex -space-x-1.5" aria-hidden>
                        {th.swatches.map((c) => (
                          <span key={c} className="h-5 w-5 rounded-full border-2 border-surface" style={{ background: c }} />
                        ))}
                      </div>
                    </div>
                    {on && (
                      <span className="check-pop absolute right-5 top-5 grid h-8 w-8 place-items-center rounded-full bg-primary text-on-primary shadow-elev-2">
                        <Icon name="check" size={20} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </Section>
        </div>

        <div className="lg:col-span-2">
          <Section
            icon="menu"
            title={bn ? "মেনুর ধরন" : "Menu style"}
            hint={bn ? "ট্যাবলেট আর কম্পিউটারে পাশের মেনু। ফোনে নিচে ভাসমান ডক আর ☰ মেনু থাকে।" : "The side menu on tablets and computers. Phones get a floating dock at the bottom and a ☰ drawer."}
          >
            <div role="radiogroup" aria-label={bn ? "মেনুর ধরন" : "Menu style"} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {MENUS.map((m) => {
                const on = s.menu === m.id;
                return (
                  <button
                    key={m.id}
                    role="radio"
                    data-agent={`settings.menu.${m.id}`}
                    aria-checked={on}
                    onClick={(e) => update(m.id === "rail" ? { menu: "rail" } : { menu: m.id, menuWide: m.id }, e)}
                    className="menu-card state-layer relative overflow-hidden rounded-lg border border-outline-variant bg-surface-container-low p-3 text-left"
                  >
                    <MenuPreview id={m.id} />
                    <p className="mt-3 px-1 text-title-m text-on-surface">{bn ? m.bn : m.name}</p>
                    <p className="px-1 text-body-s text-on-surface-variant">{bn ? m.aboutBn : m.about}</p>
                    {on && (
                      <span className="check-pop absolute right-5 top-5 grid h-8 w-8 place-items-center rounded-full bg-primary text-on-primary shadow-elev-2">
                        <Icon name="check" size={20} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </Section>
        </div>

        <Section icon="dark_mode" title={bn ? "আলো ও অন্ধকার" : "Light and dark"} hint={bn ? "নাইট মোড: অন্ধকার ঘরে চোখের আরাম, OLED ফোনে ব্যাটারি বাঁচায়।" : "Night is pure black and dimmer: easy on the eyes in a dark room, and it saves battery on OLED phones."}>
          <Segmented
            label={bn ? "মোড" : "Mode"}
            agent="settings.mode"
            value={s.mode}
            options={MODES.map((m) => ({ id: m.id, label: bn ? m.bn : m.en, icon: m.icon }))}
            onPick={(id, e) => update({ mode: id }, e)}
          />
        </Section>

        <Section icon="text_size" title={bn ? "লেখার আকার" : "Display size"} hint={bn ? "লেখা আর বোতাম একসাথে বড় বা ছোট হবে।" : "Text and buttons grow or shrink together."}>
          <Segmented label={bn ? "আকার" : "Size"} agent="settings.size" value={s.size} options={SIZES.map((z) => ({ id: z.id, label: bn ? z.bn : z.en }))} onPick={(id) => update({ size: id })} />
          <p className="mt-4 rounded-md bg-surface-container p-4 text-body-l text-on-surface">
            {bn ? "ঢাকা মেডিকেলে ও পজিটিভ রক্ত ২ ব্যাগ লাগবে।" : "2 bags of O+ needed at Dhaka Medical tonight."}
          </p>
        </Section>

        <div className="lg:col-span-2">
          <Section icon="text_size" title={bn ? "ফন্ট" : "Font"} hint={bn ? "ইংরেজি আর বাংলার জন্য একজোড়া ফন্ট। নতুন ফন্টগুলো প্রথমবার ইন্টারনেট থেকে আসে।" : "A pair of fonts: one for English, one for Bangla. The new ones load from the internet the first time."}>
            <div role="radiogroup" aria-label={bn ? "ফন্ট" : "Font"} className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {FONT_CHOICES.map((f) => {
                const on = s.font === f.id;
                const pair = f.id === "theme" ? null : FONTS[f.id];
                return (
                  <button
                    key={f.id}
                    role="radio"
                    aria-checked={on}
                    data-agent={`settings.font.${f.id}`}
                    onClick={() => update({ font: f.id })}
                    className="menu-card state-layer relative overflow-hidden rounded-lg border border-outline-variant bg-surface-container-low p-4 text-left"
                  >
                    <p className="text-label-l text-on-surface-variant">{pair ? pair.name : bn ? "থিমের ফন্ট" : "Theme font"}</p>
                    <p className="mt-2 truncate text-headline-s text-on-surface" style={pair ? { fontFamily: `${pair.latin}, ${pair.bangla}, sans-serif` } : undefined}>
                      RoktoDoot <span className="text-primary">রক্তদূত</span>
                    </p>
                    <p className="mt-1 truncate text-body-m text-on-surface-variant" style={pair ? { fontFamily: `${pair.latin}, ${pair.bangla}, sans-serif` } : undefined}>
                      O+ 2 bags · ও পজিটিভ ২ ব্যাগ লাগবে
                    </p>
                    <p className="mt-2 text-body-s text-on-surface-variant">{bn ? f.aboutBn : f.about}</p>
                    {on && (
                      <span className="check-pop absolute right-3 top-3 grid h-7 w-7 place-items-center rounded-full bg-primary text-on-primary shadow-elev-2">
                        <Icon name="check" size={18} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </Section>
        </div>

        <Section icon="sparkle" title={bn ? "অ্যানিমেশন" : "Motion"} hint={bn ? "নড়াচড়া পছন্দ না হলে কমিয়ে দিন।" : "Turn movement down if it's distracting or makes you feel unwell."}>
          <Row title={bn ? "অ্যানিমেশন" : "Animations"} hint={bn ? "পাতা, কার্ড আর বোতামের নড়াচড়া" : "Pages, cards and buttons move smoothly"}>
            <Switch checked={s.motion === "full"} onChange={(v) => update({ motion: v ? "full" : "reduced" })} label={bn ? "অ্যানিমেশন" : "Animations"} />
          </Row>
          <Row title={bn ? "রক্তের ইফেক্ট" : "Blood effects"} hint={bn ? "পড়ন্ত ফোঁটা, হৃদস্পন্দন রেখা, রক্তকণিকা" : "Falling drops, heartbeat line, blood cells"}>
            <Switch checked={s.effects} onChange={(v) => update({ effects: v })} label={bn ? "রক্তের ইফেক্ট" : "Blood effects"} />
          </Row>
        </Section>

        <Section icon="translate" title={bn ? "ভাষা" : "Language"} hint={bn ? "অ্যাপের ভাষা। সহকারী আপনি যে ভাষায় বলবেন সেই ভাষায় উত্তর দেয়।" : "The app's language. The assistant answers in whatever language you use."}>
          <Segmented
            label={bn ? "ভাষা" : "Language"}
            agent="settings.lang"
            value={lang}
            options={[
              { id: "en", label: "English" },
              { id: "bn", label: "বাংলা" },
            ]}
            onPick={(id) => setLang(id)}
          />
        </Section>

        <Section icon="forum" title={bn ? "সহকারী" : "Assistant"}>
          <p className="mb-2 text-title-s text-on-surface">{bn ? "সহকারীর মোড" : "Assistant mode"}</p>
          <Segmented
            label={bn ? "সহকারীর মোড" : "Assistant mode"}
            agent="settings.botmode"
            value={s.botMode}
            options={BOT_MODES.map((m) => ({ id: m.id, label: bn ? m.bn : m.en, icon: m.icon }))}
            onPick={(id) => update({ botMode: id })}
          />
          <p key={s.botMode} className="anim-fade mb-2 mt-3 rounded-md bg-surface-container p-3 text-body-m text-on-surface-variant">
            {(() => {
              const m = BOT_MODES.find((x) => x.id === s.botMode) ?? BOT_MODES[1];
              return bn ? m.aboutBn : m.about;
            })()}
          </p>
          <p className="mb-2 mt-4 text-title-s text-on-surface">{bn ? "উত্তর দেবে" : "Reply in"}</p>
          <Segmented
            label={bn ? "উত্তরের ভাষা" : "Reply language"}
            agent="settings.botlang"
            value={s.botLang}
            options={[
              { id: "match", label: bn ? "আমার ভাষায়" : "Match me" },
              { id: "bn", label: "সবসময় বাংলা" },
              { id: "en", label: "Always English" },
            ]}
            onPick={(id) => update({ botLang: id })}
          />
          <p className="mb-2 mt-2 text-body-s text-on-surface-variant">
            {bn
              ? "“আমার ভাষায়”: ইংরেজিতে লিখলে ইংরেজিতে, বাংলা বা বাংলিশে লিখলে বাংলায় উত্তর। মাইকও এই ভাষায় শুনবে।"
              : "“Match me”: English gets English; Bangla or Banglish gets Bangla. The mic listens in this language too."}
          </p>
          <Row
            title={bn ? "কাজ দেখাও" : "Show what it does"}
            hint={bn ? "কার্সর, হাইলাইট আর টাইপ করা স্ক্রিনে দেখা যাবে। বন্ধ করলে চুপচাপ দ্রুত কাজ করবে।" : "A cursor, highlights and typing on the page. Off: it works quickly and quietly."}
          >
            <Switch agent="settings.botshow" checked={s.botShow} onChange={(v) => update({ botShow: v })} label={bn ? "কাজ দেখাও" : "Show what it does"} />
          </Row>
          <Row title={bn ? "উত্তর পড়ে শোনানো" : "Read replies aloud"} hint={bn ? "প্রতিটি উত্তর শব্দ করে পড়বে" : "Speak every reply, typed or spoken"}>
            <Switch checked={voice} onChange={setVoiceOn} label={bn ? "উত্তর পড়ে শোনানো" : "Read replies aloud"} />
          </Row>
          <Row title={bn ? "চ্যাটের ইতিহাস" : "Chat history"} hint={bn ? "এই ট্যাবের কথোপকথন" : "The conversation in this tab"}>
            <Button variant="outlined" icon="delete" onClick={clearChat}>
              {bn ? "মুছুন" : "Clear"}
            </Button>
          </Row>
        </Section>

        {user && (
          <div className="lg:col-span-2">
            <AccountSection />
          </div>
        )}

        <Section icon="info" title={bn ? "অ্যাপ সম্পর্কে" : "About"}>
          <p className="text-body-m text-on-surface-variant">
            {bn
              ? "রক্তদূত ০.৭। সেটিংস শুধু এই ডিভাইসে সংরক্ষিত থাকে। রক্তদূত স্বেচ্ছাসেবকদের সমন্বয় করে, এটি চিকিৎসা পরামর্শ নয়।"
              : "RoktoDoot 0.7. Settings are saved on this device only. RoktoDoot coordinates volunteers; it is not medical advice."}
          </p>
          <Button variant="text" icon="history" className="mt-3 -ml-3" onClick={reset}>
            {bn ? "সব সেটিংস আগের মতো করুন" : "Reset all settings"}
          </Button>
        </Section>
      </div>
      <Snackbar message={msg} onClose={() => setMsg("")} />
    </div>
  );
}

export default function Page() {
  return <SettingsPage />;
}
