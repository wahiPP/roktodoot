"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BloodDrop, FallingDrops, HeartbeatLine } from "@/components/Blood";
import { Icon, type IconName } from "@/components/Icon";
import { Button, Card, Chip, TextArea } from "@/components/md";
import { useAuth, useLang } from "@/components/Providers";
import { RingsDiagram } from "@/components/RingsDiagram";
import { api, ApiError } from "@/lib/api";
import type { BloodRequest } from "@/lib/types";

const EXAMPLES = [
  "Dhaka Medical e O+ lagbe, 2 bag, aj raate",
  "স্কয়ার হাসপাতালে বি নেগেটিভ ১ ব্যাগ, জরুরি",
  "AB+ 1 bag needed at United Hospital tomorrow morning",
];

/** Types the example messages out one letter at a time, then deletes them. */
function useTypewriter(lines: string[]) {
  const [state, setState] = useState({ line: 0, chars: 0, deleting: false });
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setState({ line: 0, chars: lines[0].length, deleting: false });
      return;
    }
    const full = lines[state.line];
    let delay = state.deleting ? 22 : 55;
    if (!state.deleting && state.chars === full.length) delay = 2200;
    const id = setTimeout(() => {
      setState((s) => {
        const f = lines[s.line];
        if (!s.deleting && s.chars < f.length) return { ...s, chars: s.chars + 1 };
        if (!s.deleting) return { ...s, deleting: true };
        if (s.chars > 0) return { ...s, chars: s.chars - 1 };
        return { line: (s.line + 1) % lines.length, chars: 0, deleting: false };
      });
    }, delay);
    return () => clearTimeout(id);
  }, [state, lines]);
  return { text: lines[state.line].slice(0, state.chars), full: lines[state.line] };
}

export default function Home() {
  const { user } = useAuth();
  const { t, lang } = useLang();
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const typed = useTypewriter(EXAMPLES);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    if (!user) {
      try {
        sessionStorage.setItem("rd_draft", text);
      } catch {
        /* ignore */
      }
      router.push("/login?next=/request/new");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await api<BloodRequest>("/requests", { method: "POST", body: { text } });
      router.push(`/request/new?id=${r.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Check your connection and try again.");
      setBusy(false);
    }
  }

  const features: { icon: IconName; title: string; body: string }[] =
    lang === "bn"
      ? [
          { icon: "translate", title: "বাংলা, ইংরেজি বা বাংলিশ", body: "যেভাবে খুশি লিখুন, আমরা বুঝে নেব।" },
          { icon: "radar", title: "লাইভ মানচিত্র", body: "প্রতিটি ধাপ মানচিত্রে দেখুন।" },
          { icon: "shield", title: "গোপনীয়তা আগে", body: "রাজি হওয়ার আগে কারও নম্বর দেখা যায় না।" },
        ]
      : [
          { icon: "translate", title: "Bangla, English or Banglish", body: "Write it however you like. We understand it." },
          { icon: "radar", title: "Watch it live", body: "Every step of the search on a map." },
          { icon: "shield", title: "Private by default", body: "No phone numbers until a donor says yes." },
        ];

  return (
    <div className="mx-auto w-full max-w-7xl px-5 pb-12 pt-6 sm:px-8 md:px-12 md:pt-10">
      <div className="stagger grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Card variant="filled" className="hero-panel relative isolate overflow-hidden bg-primary-container p-6 text-on-primary-container sm:p-10">
          <span aria-hidden className="blob -left-16 -top-20 h-64 w-64 bg-surface-container-lowest" />
          <span aria-hidden className="blob -bottom-24 left-1/3 h-72 w-72 bg-primary/25 [animation-delay:-5s]" />
          <span aria-hidden className="blob -right-10 top-10 h-56 w-56 bg-tertiary-container [animation-delay:-9s]" />
          <svg aria-hidden viewBox="0 0 400 400" className="pointer-events-none absolute -bottom-40 -right-40 w-[520px] opacity-[0.14]">
            {[60, 110, 160, 195].map((r, i) => (
              <circle key={r} cx="200" cy="200" r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={i ? "6 8" : undefined} className="donor-dot" style={{ animationDelay: `${200 + i * 180}ms` }} />
            ))}
          </svg>
          <FallingDrops count={10} className="text-primary/40" />
          <BloodDrop size={92} level={68} className="pointer-events-none absolute right-6 top-6 hidden sm:block lg:right-10 lg:top-10" />
          <HeartbeatLine className="pointer-events-none absolute inset-x-0 bottom-3 text-primary/40" />
          <form onSubmit={submit} className="relative">
            <span className="inline-flex items-center gap-2 rounded-full bg-surface-container-lowest/60 px-3 py-1 text-label-l backdrop-blur">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
              </span>
              <span lang="bn">রক্ত লাগবে?</span>
            </span>
            <h1 className="mt-4 text-display-s font-medium tracking-tight sm:text-display-m xl:text-display-l">
              {lang === "bn" ? "রক্ত খুঁজুন, দ্রুত" : "Need blood?"}
            </h1>
            <p className="mt-3 max-w-xl text-body-l opacity-90 sm:text-title-l sm:font-normal">
              {lang === "bn" ? t("tagline") : "Write who needs blood, where, and how many bags. We find donors nearby and contact them for you."}
            </p>
            <button
              type="button"
              onClick={() => setText(typed.full)}
              className="mt-6 flex min-h-12 max-w-full items-start gap-2 text-left text-body-m sm:min-h-6 text-on-primary-container/80 transition-colors hover:text-on-primary-container"
            >
              <Icon name="edit" size={16} className="shrink-0" />
              <span className="min-w-0 break-words">
                {lang === "bn" ? "যেমন: " : "Try: "}
                <span className="font-medium">{typed.text}</span>
                <span aria-hidden className="ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 animate-pulse bg-current" />
              </span>
            </button>
            <TextArea
              id="need"
              className="mt-3"
              label={t("needBlood")}
              labelBg="bg-primary-container"
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("placeholder")}
              error={error || undefined}
            />
            <div className="mt-3 flex flex-wrap gap-2" aria-label="Examples">
              {EXAMPLES.map((ex) => (
                <Chip key={ex} icon="edit" onClick={() => setText(ex)} className="max-w-full bg-surface-container-lowest/60">
                  {ex}
                </Chip>
              ))}
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-2">
              <Button type="submit" size="lg" icon="search" disabled={busy || !text.trim()} className={`shadow-elev-1 ${text.trim() && !busy ? "shine glow" : ""}`}>
                {busy ? "…" : t("findDonors")}
              </Button>
              <Button variant="text" href={user ? "/request/new?form=1" : "/login?next=/request/new%3Fform%3D1"}>
                {t("useForm")}
              </Button>
            </div>
          </form>
        </Card>

        <Card variant="outlined" className="p-6 sm:p-8">
          <h2 className="text-title-l text-on-surface">{t("howTitle")}</h2>
          <p className="mb-2 mt-1 text-body-m text-on-surface-variant">{t("how1")}</p>
          <RingsDiagram lang={lang} />
        </Card>
      </div>

      <div className="reveal reveal-stagger mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {features.map((f) => (
          <Card key={f.title} variant="filled" className="lift group flex items-start gap-4 bg-surface-container-low p-5">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-md bg-secondary-container text-on-secondary-container transition-transform duration-500 ease-emphasized group-hover:-rotate-6 group-hover:scale-110">
              <Icon name={f.icon} />
            </span>
            <span>
              <span className="block text-title-m text-on-surface">{f.title}</span>
              <span className="block text-body-m text-on-surface-variant">{f.body}</span>
            </span>
          </Card>
        ))}
      </div>

      <Card variant="elevated" className="reveal mt-6 flex flex-wrap items-center gap-4 overflow-hidden bg-gradient-to-r from-success-container/70 to-surface-container-low p-5 sm:p-6">
        <span className="anim-heartbeat grid h-12 w-12 place-items-center rounded-full bg-success text-on-success">
          <Icon name="favorite" />
        </span>
        <p className="min-w-[200px] flex-1 text-title-m font-normal text-on-surface">
          {user?.is_donor
            ? lang === "bn"
              ? "আপনি একজন রক্তদাতা। ধন্যবাদ! প্রোফাইলে আপনার প্রস্তুতি দেখুন।"
              : "You're a registered donor. Thank you! See when you can give next."
            : t("donorPitch")}
        </p>
        <Button variant="success" icon="person" href={user ? "/donor" : "/login?next=/donor"}>
          {user?.is_donor ? (lang === "bn" ? "আমার প্রোফাইল" : "My donor profile") : t("beDonor")}
        </Button>
      </Card>

      <p className="mt-6 flex items-center gap-2 text-body-s text-on-surface-variant">
        <Icon name="info" size={16} />
        {t("notMedical")}
      </p>
    </div>
  );
}
