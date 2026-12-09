"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { runSteps, snapshot, type RunControl, type RunStyle, type StepStatus, type UIStep } from "@/lib/agentDriver";
import { api, apiBlob, ApiError } from "@/lib/api";
import { loadSettings, saveSettings, type BotMode } from "@/lib/settings";
import type { BloodRequest } from "@/lib/types";
import { BloodDrop } from "./Blood";
import { Icon } from "./Icon";
import { useAuth, useLang } from "./Providers";

interface Action {
  label: string;
  href: string;
}
interface Msg {
  id: number;
  role: "user" | "bot";
  text: string;
  actions?: Action[];
  lang?: "en" | "bn";
  voice?: boolean; // the person said it rather than typed it
  steps?: { say: string; status: StepStatus }[]; // what the assistant did on the website
}
interface ChatReply {
  reply: string;
  lang: "en" | "bn";
  actions: Action[];
  suggestions: string[];
  state: Record<string, unknown>;
  did: string | null;
  ui?: UIStep[];
  watch?: number | null;
}

// ------------------------------------------------------------------ following a request

/** Requests the assistant is following until a donor says yes (kept across pages and reloads). */
interface Watched {
  id: number;
  lang: "en" | "bn";
  status: string | null;
  since: number;
}
const WATCH = "rd_watch";
const DONE = new Set(["ACCEPTED", "FULFILLED", "CANCELLED", "EXPIRED", "REJECTED"]);

function loadWatch(): Watched[] {
  try {
    return (JSON.parse(localStorage.getItem(WATCH) || "[]") as Watched[]).filter((w) => Date.now() - w.since < 26 * 3600 * 1000);
  } catch {
    return [];
  }
}
function saveWatch(w: Watched[]) {
  try {
    localStorage.setItem(WATCH, JSON.stringify(w));
  } catch {
    /* ignore */
  }
}

/** What to tell the person when their request moves on. */
function progressNote(r: BloodRequest, lang: "en" | "bn"): { text: string; actions: Action[]; big?: boolean } | null {
  const bn = lang === "bn";
  const open = { label: bn ? "অনুরোধ দেখুন" : "Open the request", href: `/requests/${r.id}` };
  switch (r.status) {
    case "WAVE_1":
      return { text: bn ? `অনুরোধ #${r.id} চালু হয়েছে। এখন সবচেয়ে কাছের (৫ কিমির মধ্যে) রক্তদাতাদের জানাচ্ছি। কেউ রাজি হলেই বলব।` : `Request #${r.id} is live. I'm asking the closest donors (within 5 km) now, and I'll tell you as soon as someone says yes.`, actions: [open] };
    case "WAVE_2":
      return { text: bn ? "এখনো কেউ রাজি হননি, তাই ১০ কিমি পর্যন্ত খোঁজা বাড়িয়েছি।" : "Nobody has said yes yet, so I've widened the search to 10 km.", actions: [] };
    case "WAVE_3":
      return { text: bn ? "এখনো খুঁজছি। এবার ২৫ কিমির মধ্যে মিলে যাওয়া সব রক্তদাতাকে জানাচ্ছি।" : "Still searching. Now asking every matching donor within 25 km.", actions: [] };
    case "BANK_FALLBACK":
      return { text: bn ? "এখনো কোনো রক্তদাতা রাজি হননি। আমি চেষ্টা চালিয়ে যাচ্ছি, এর মধ্যে কাছের ব্লাড ব্যাংকে ফোন করতে পারেন।" : "No donor has said yes yet. I'm still trying; meanwhile you can call a nearby blood bank.", actions: [open] };
    case "HELD":
      return { text: bn ? "রক্তদাতাদের জানানোর আগে একজন স্বেচ্ছাসেবক অনুরোধটি দেখছেন। পাঠানো হলেই জানাব।" : "A volunteer is checking your request before donors are contacted. I'll tell you when it goes out.", actions: [open] };
    case "REJECTED":
      return { text: bn ? "দুঃখিত, অনুরোধটি প্রকাশ করা যায়নি। তথ্যগুলো দেখুন অথবা ব্লাড ব্যাংকে ফোন করুন।" : "Sorry, this request wasn't published. Please check the details or call a blood bank.", actions: [open] };
    case "ACCEPTED": {
      const d = r.donor_contact;
      const name = d?.name || (bn ? "একজন রক্তদাতা" : "A donor");
      const group = d?.blood_group ? ` (${d.blood_group})` : "";
      const text = d?.phone
        ? bn
          ? `সুখবর! ${name}${group} রক্ত দিতে রাজি হয়েছেন। এখনই ${d.phone} নম্বরে ফোন করে ${r.hospital_name ?? "হাসপাতালে"} কোথায় আসতে হবে জানিয়ে দিন।`
          : `Good news! ${name}${group} said yes. Call them now on ${d.phone} and tell them where to come at ${r.hospital_name ?? "the hospital"}.`
        : bn
          ? `সুখবর! ${name}${group} রক্ত দিতে রাজি হয়েছেন। যোগাযোগের নম্বর অনুরোধের পাতায় আছে।`
          : `Good news! ${name}${group} said yes. Their number is on the request page.`;
      const actions: Action[] = d?.phone ? [{ label: bn ? `${name}-কে ফোন করুন` : `Call ${name}`, href: `tel:${d.phone}` }, open] : [open];
      return { text, actions, big: true };
    }
    case "FULFILLED":
      return { text: bn ? "অনুরোধটি সম্পন্ন হিসেবে চিহ্নিত হয়েছে। রোগীর দ্রুত সুস্থতা কামনা করি।" : "The request is marked as done. Wishing the patient a quick recovery.", actions: [] };
    case "EXPIRED":
      return { text: bn ? "২৪ ঘণ্টা পর অনুরোধটি বন্ধ হয়ে গেছে। দরকার হলে আবার বলুন।" : "The request closed after 24 hours. Tell me if you still need blood.", actions: [] };
    default:
      return null;
  }
}

const STORE = "rd_chat";

// ------------------------------------------------------------------ speech (Web Speech API)

interface SpeechRec {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

/** Speech-to-text, where the browser has it (Chrome, Edge, Samsung Internet, Safari). */
function speechRecognition(): (new () => SpeechRec) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Text tidied for reading aloud: bullets, emoji and "#12" read awkwardly. */
function speakable(text: string): string {
  return text
    .replace(/[•·]/g, ", ")
    .replace(/[\u{1F300}-\u{1FAFF}❤️]/gu, "")
    .replace(/#(\d+)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Chrome fills the voice list a moment after the page loads; wait for it briefly. */
function voicesReady(): Promise<void> {
  const synth = window.speechSynthesis;
  if (!synth || synth.getVoices().length) return Promise.resolve();
  return new Promise((res) => {
    const done = () => res();
    synth.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1200);
  });
}

function pickVoice(lang: "en" | "bn"): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const want = lang === "bn" ? ["bn-bd", "bn-in", "bn"] : ["en-gb", "en-us", "en-in", "en"];
  for (const w of want) {
    const v = voices.find((x) => x.lang.toLowerCase().replace("_", "-").startsWith(w));
    if (v) return v;
  }
  return null;
}

// ------------------------------------------------------------------ location

/** Asks for the device location only when the person taps a location option. */
function getLocation(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 120000 },
    );
  });
}

/** Location without a prompt, if the person already allowed it for this site. */
async function quietLocation(): Promise<{ lat: number; lng: number } | null> {
  try {
    const perm = await navigator.permissions?.query({ name: "geolocation" as PermissionName });
    if (perm?.state === "granted") return getLocation();
  } catch {
    /* permissions API not available */
  }
  return null;
}

/**
 * The RoktoDoot assistant: a chat window in English and Bangla that can act for you
 * (find blood, make your donor profile, show your requests, pause donating...).
 * You can type or talk to it, and it can read its answers aloud.
 */
export function ChatBot() {
  const { user, refresh } = useAuth();
  const { lang } = useLang();
  const router = useRouter();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [state, setState] = useState<Record<string, unknown>>({});
  const [sugg, setSugg] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState(false);
  // Speech: listening to the microphone, reading replies aloud.
  const [canListen, setCanListen] = useState(false);
  const [canSpeak, setCanSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  // Hands-free conversation (Auto mode): the mic sends when you pause, and listens again
  // after the assistant has answered, until you tap the mic to end it.
  const [talking, setTalking] = useState(false);
  const talkRef = useRef(false);
  const interimRef = useRef("");
  const silenceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [speakOn, setSpeakOn] = useState(false);
  // How the assistant works: mode (auto / ask / guide / manual) and whether it shows its steps.
  const [botMode, setBotMode] = useState<BotMode>("ask");
  const [botShow, setBotShow] = useState(true);
  // Reply language: match the person (default), or always Bangla / always English.
  const [replyIn, setReplyIn] = useState<"match" | "bn" | "en">("match");
  const controlRef = useRef<RunControl>({});
  const [speakingId, setSpeakingId] = useState<number | null>(null);
  const [micError, setMicError] = useState("");
  const recRef = useRef<SpeechRec | null>(null);
  // The mic keeps listening until the person taps it again; then it sends what it heard.
  const wantMicRef = useRef(false);
  const heardRef = useRef("");
  // Using the website for the person: the step it's on, and a way to stop it.
  const [acting, setActing] = useState<{ say: string; i: number; n: number; style: RunStyle; waiting?: boolean } | null>(null);
  const stopRef = useRef<AbortController | null>(null);
  // The language the mic listens in. Follows the conversation; the person can switch it.
  const [micLang, setMicLang] = useState<"en" | "bn">(lang);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const nextId = useRef(1);
  // The assistant's language: the app's, unless Settings says always Bangla / always English.
  const bn = replyIn === "match" ? lang === "bn" : replyIn === "bn";
  // The conversation's language: the last reply's, else the assistant's.
  const convLang: "en" | "bn" = [...msgs].reverse().find((m) => m.role === "bot" && m.lang)?.lang ?? (bn ? "bn" : "en");
  const cbn = convLang === "bn";
  // The mic follows the conversation's language (the person can still switch it).
  useEffect(() => setMicLang(replyIn === "match" ? convLang : replyIn), [convLang, replyIn]);

  const starters = useCallback(
    () => (bn ? ["আমার রক্ত লাগবে", "আমি রক্তদাতা হতে চাই", "আমার অনুরোধের অবস্থা", "কাছের ব্লাড ব্যাংক"] : ["I need blood", "Make me a donor", "Status of my request", "Nearest blood bank"]),
    [bn],
  );

  const greeting = useCallback(
    (): Msg => ({
      id: 0,
      role: "bot",
      lang: bn ? "bn" : "en",
      text: bn
        ? "আসসালামু আলাইকুম! আমি রক্তদূত সহকারী। রক্ত খুঁজে দেওয়া, রক্তদাতা প্রোফাইল বানানো, আপনার অনুরোধের খবর জানানো সব আমি করে দিতে পারি। লিখুন বা মাইক্রোফোনে বলুন।"
        : "Hi! I'm the RoktoDoot assistant. I can find blood for you, make your donor profile, check your requests and more. Type, or tap the microphone and talk.",
    }),
    [bn],
  );

  // What this browser can do, and the saved "read aloud" choice.
  useEffect(() => {
    setCanListen(!!speechRecognition());
    setCanSpeak("speechSynthesis" in window);
    try {
      setSpeakOn(localStorage.getItem("rd_chat_voice") === "1");
    } catch {
      /* ignore */
    }
    window.speechSynthesis?.getVoices(); // Chrome loads voices lazily
    return () => {
      wantMicRef.current = false;
      talkRef.current = false;
      setTalking(false);
      recRef.current?.abort();
      window.speechSynthesis?.cancel();
    };
  }, []);

  // Restore this tab's conversation.
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORE) || "null");
      if (saved?.msgs?.length) {
        setMsgs(saved.msgs);
        setState(saved.state || {});
        setSugg(saved.sugg || []);
        nextId.current = Math.max(...saved.msgs.map((m: Msg) => m.id)) + 1;
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE, JSON.stringify({ msgs: msgs.slice(-40), state, sugg }));
    } catch {
      /* ignore */
    }
  }, [msgs, state, sugg]);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("rd:open-chat", onOpen);
    return () => window.removeEventListener("rd:open-chat", onOpen);
  }, []);

  // Settings page: "read replies aloud" switch and "clear chat history".
  useEffect(() => {
    const onSettings = () => {
      try {
        setSpeakOn(localStorage.getItem("rd_chat_voice") === "1");
      } catch {
        /* ignore */
      }
      const st = loadSettings();
      setBotMode(st.botMode);
      setBotShow(st.botShow);
      setReplyIn(st.botLang);
    };
    onSettings();
    const onCleared = () => {
      setMsgs([]);
      setState({});
      setSugg([]);
    };
    window.addEventListener("rd:settings", onSettings);
    window.addEventListener("rd:chat-cleared", onCleared);
    return () => {
      window.removeEventListener("rd:settings", onSettings);
      window.removeEventListener("rd:chat-cleared", onCleared);
    };
  }, []);

  useEffect(() => {
    if (!open) {
      wantMicRef.current = false;
      talkRef.current = false;
      setTalking(false);
      recRef.current?.abort();
      window.speechSynthesis?.cancel();
      return;
    }
    setUnread(false);
    if (!msgs.length) {
      setMsgs([greeting()]);
      setSugg(starters());
    }
    setTimeout(() => inputRef.current?.focus(), 350);
  }, [open, msgs.length, greeting, starters]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [msgs, busy, listening]);

  const speakRef = useRef<((id: number, words: string, l: "en" | "bn") => void) | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const noVoiceToldRef = useRef(false);
  /**
   * Read a reply aloud. Uses the server's natural neural voice first,
   * and falls back to the browser's built-in voice if the server is unavailable.
   */
  const speak = useCallback(async (id: number, words: string, replyLang: "en" | "bn") => {
    const synth = window.speechSynthesis;
    synth?.cancel();
    audioRef.current?.pause();
    const done = () => setSpeakingId((cur) => (cur === id ? null : cur));
    setSpeakingId(id);
    try {
      const blob = await apiBlob("/chat/speak", { text: speakable(words).slice(0, 1500), lang: replyLang });
      const a = new Audio(URL.createObjectURL(blob));
      audioRef.current = a;
      a.onended = a.onerror = () => {
        URL.revokeObjectURL(a.src);
        done();
      };
      await a.play();
      return;
    } catch {
      /* server voice unavailable: fall back to browser speechSynthesis */
    }
    await voicesReady();
    const v = synth ? pickVoice(replyLang) : null;
    if (synth && v) {
      const u = new SpeechSynthesisUtterance(speakable(words));
      u.lang = v.lang;
      u.voice = v;
      u.rate = replyLang === "bn" ? 0.95 : 1;
      u.onend = u.onerror = done;
      synth.speak(u);
      return;
    }
    done();
    if (!noVoiceToldRef.current) {
      noVoiceToldRef.current = true;
      setMsgs((m) => [
        ...m,
        {
          id: nextId.current++,
          role: "bot",
          lang: replyLang,
          text:
            replyLang === "bn"
              ? "এই ব্রাউজারে বাংলা কণ্ঠ নেই, তাই পড়ে শোনাতে পারছি না। Microsoft Edge-এ রক্তদূত খুলুন (এতে বাংলা কণ্ঠ আছে), অথবা সার্ভারে ভয়েস চালু করুন।"
              : "This browser has no voice for this language, so I can't read it aloud. Open RoktoDoot in Microsoft Edge, or enable server voice.",
        },
      ]);
    }
  }, []);

  speakRef.current = speak;

  function stopSpeaking() {
    window.speechSynthesis?.cancel();
    audioRef.current?.pause();
    setSpeakingId(null);
  }

  function toggleSpeak() {
    const next = !speakOn;
    setSpeakOn(next);
    if (!next) stopSpeaking();
    try {
      localStorage.setItem("rd_chat_voice", next ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  async function send(raw: string, fromVoice = false) {
    const message = raw.trim();
    if (!message || busy) return;
    setText("");
    setSugg([]);
    setMsgs((m) => [...m, { id: nextId.current++, role: "user", text: message, voice: fromVoice }]);
    setBusy(true);
    try {
      const wantsLocation = /location|অবস্থান|ekhane|এখানে|blood bank|ব্লাড ব্যাংক/i.test(message) || state.asked === "location";
      const loc = wantsLocation ? await getLocation() : await quietLocation();
      const history = msgs.slice(-8).map((m) => ({ role: m.role, text: m.text.slice(0, 1200) }));
      const r = await api<ChatReply>("/chat", {
        method: "POST",
        body: { message, lang, reply_lang: convLang, state, history, page: snapshot(), can_act: botMode !== "manual", mode: botMode, reply_in: replyIn, ...(loc ?? {}) },
      });
      const botId = nextId.current++;
      const ui = r.ui ?? [];
      setMsgs((m) => [
        ...m,
        { id: botId, role: "bot", text: r.reply, actions: r.actions, lang: r.lang, steps: ui.length ? ui.map((u) => ({ say: u.say || u.op, status: "todo" as StepStatus })) : undefined },
      ]);
      setMicLang(r.lang);
      if (r.watch) follow(r.watch, r.lang);
      // Spoken to? It answers out loud. Or always, when "read aloud" is on.
      if ((speakOn || fromVoice) && "speechSynthesis" in window) speak(botId, r.reply, r.lang);
      setState(r.state || {});
      setSugg(r.suggestions || []);
      if (!open) setUnread(true);
      if (r.did === "donor_saved") {
        await refresh();
        window.dispatchEvent(new Event("rd:data-changed"));
      }
      if (r.did === "request_confirmed") {
        window.dispatchEvent(new Event("rd:data-changed"));
        const live = r.actions.find((a) => a.href.startsWith("/requests/"));
        if (live) setTimeout(() => router.push(live.href), fromVoice || speakOn ? 4000 : 1400);
      }
      setBusy(false);
      if (ui.length) await act(botId, ui, r.lang, r.did);
      return;
    } catch (e) {
      const err =
        e instanceof ApiError && e.status === 401
          ? cbn
            ? "আবার সাইন ইন করুন।"
            : "Please sign in again."
          : cbn
            ? "দুঃখিত, এখন উত্তর দিতে পারছি না। একটু পরে আবার চেষ্টা করুন।"
            : "Sorry, I couldn't answer just now. Please try again in a moment.";
      setMsgs((m) => [...m, { id: nextId.current++, role: "bot", text: err, lang: convLang }]);
    }
    setBusy(false);
  }

  /** Carry out the assistant's steps on the website, where the person can watch. */
  async function act(botId: number, ui: UIStep[], replyLang: "en" | "bn", did: string | null) {
    const ctl = new AbortController();
    stopRef.current = ctl;
    const rb = replyLang === "bn";
    const mark = (i: number, status: StepStatus) =>
      setMsgs((m) => m.map((x) => (x.id === botId && x.steps ? { ...x, steps: x.steps.map((st, k) => (k === i ? { ...st, status } : st)) } : x)));
    const style: RunStyle = botMode === "guide" ? "guide" : botShow ? "show" : "quiet";
    setActing({ say: ui[0]?.say || "", i: 0, n: ui.length, style });
    if (style !== "quiet") await new Promise((r) => setTimeout(r, 350)); // let the chat get out of the way
    let res;
    try {
      res = await runSteps(ui, {
        navigate: (href) => router.push(href),
        signal: ctl.signal,
        style,
        lang: replyLang,
        control: controlRef.current,
        onWait: (waiting, say) => setActing((a) => (a ? { ...a, waiting, say } : a)),
        onStep: (i, status) => {
          mark(i, status);
          if (status === "doing") setActing((a) => ({ say: ui[i].say || "", i, n: ui.length, style, waiting: a?.waiting && a.i === i }));
        },
      });
    } catch {
      res = { ok: false as const, reason: "missing" as const };
    }
    stopRef.current = null;
    setActing(null);
    if (!res.ok) {
      // Mark the step it stopped on, and the rest as not done.
      setMsgs((m) =>
        m.map((x) =>
          x.id === botId && x.steps
            ? { ...x, steps: x.steps.map((st) => (st.status === "doing" ? { ...st, status: "failed" as StepStatus } : st)) }
            : x,
        ),
      );
      const what = res.target && !res.target.startsWith("#") && !res.target.startsWith("@") ? ` “${res.target}”` : "";
      const text =
        res.reason === "stopped"
          ? rb
            ? "থামিয়ে দিলাম। বাকিটা আপনি নিজে করতে পারেন, অথবা আমাকে আবার বলুন।"
            : "Stopped. You can finish it yourself, or ask me again."
          : res.reason === "no_option"
            ? rb
              ? `তালিকায়${what} পাইনি। নিজে বেছে নিন, অথবা অন্য নাম বলুন।`
              : `I couldn't find${what} in the list. Please pick it yourself, or tell me another name.`
            : res.reason === "timeout"
              ? rb
                ? "পাতাটি সাড়া দিতে দেরি করছে। স্ক্রিনে কোনো বার্তা আছে কি না দেখুন।"
                : "The page is taking too long. Check the screen for a message."
              : rb
                ? "স্ক্রিনে যা খুঁজছিলাম তা পাইনি। পাতাটি বদলে গেছে হয়তো। আবার বলুন।"
                : "I couldn't find what I needed on the screen. The page may have changed. Please ask again.";
      setMsgs((m) => [...m, { id: nextId.current++, role: "bot", text, lang: replyLang }]);
    } else if (did === "request_submitting" || did === "donor_saving") {
      await refresh();
      window.dispatchEvent(new Event("rd:data-changed"));
    }
    if (open) setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 300);
  }

  /** Talk instead of typing. Listens in the app's language: Bangla (bn-BD) or English. */
  function endTalk() {
    talkRef.current = false;
    setTalking(false);
    if (silenceRef.current) clearTimeout(silenceRef.current);
    if (idleRef.current) clearTimeout(idleRef.current);
  }

  function listen() {
    const Rec = speechRecognition();
    if (!Rec) return;
    if (talkRef.current && !listening) {
      endTalk(); // the assistant is answering: tapping ends the conversation
      return;
    }
    if (busy) return;
    if (listening) {
      endTalk();
      wantMicRef.current = false; // tapped again: stop and send
      recRef.current?.stop();
      return;
    }
    if (botMode === "auto") {
      talkRef.current = true;
      setTalking(true);
    }
    beginListening(Rec);
  }

  function beginListening(Rec: new () => SpeechRec) {
    stopSpeaking();
    setMicError("");
    setText("");
    heardRef.current = "";
    interimRef.current = "";
    wantMicRef.current = true;
    setListening(true);
    startRec(Rec);
    if (talkRef.current) {
      // Nobody has spoken for two minutes: end the conversation.
      if (idleRef.current) clearTimeout(idleRef.current);
      idleRef.current = setTimeout(() => {
        if (!heardRef.current && !interimRef.current) {
          endTalk();
          wantMicRef.current = false;
          recRef.current?.stop();
        }
      }, 120000);
    }
  }

  /** In a conversation, a pause in speech means "send it". */
  function noteSpeech() {
    if (!talkRef.current) return;
    if (silenceRef.current) clearTimeout(silenceRef.current);
    silenceRef.current = setTimeout(() => {
      const said = (heardRef.current + " " + interimRef.current).trim();
      if (!said) return;
      heardRef.current = said;
      interimRef.current = "";
      wantMicRef.current = false; // onend sends it; the conversation carries on after the reply
      recRef.current?.stop();
    }, 1500);
  }

  // Conversation: once the assistant has answered (and finished speaking and acting), listen again.
  useEffect(() => {
    if (!talking || !open || listening || busy || acting || speakingId !== null) return;
    const Rec = speechRecognition();
    if (!Rec) return;
    const t = setTimeout(() => {
      if (talkRef.current) beginListening(Rec);
    }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [talking, open, listening, busy, acting, speakingId]);

  function startRec(Rec: new () => SpeechRec) {
    const rec = new Rec();
    rec.lang = micLang === "bn" ? "bn-BD" : "en-US";
    rec.interimResults = true;
    rec.continuous = true;
    const before = heardRef.current; // what earlier sessions heard (the browser restarts after pauses)
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript + " ";
        else interim += r[0].transcript;
      }
      heardRef.current = (before + " " + finalText).trim();
      interimRef.current = interim.trim();
      setText((heardRef.current + " " + interim).trim());
      noteSpeech();
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return; // a pause: keep listening
      wantMicRef.current = false;
      endTalk();
      setMicError(
        e.error === "not-allowed" || e.error === "service-not-allowed"
          ? bn
            ? "মাইক্রোফোনের অনুমতি বন্ধ। ব্রাউজারের ঠিকানা বারের পাশে অনুমতি দিন।"
            : "Microphone permission is off. Allow it from the browser's address bar."
          : e.error === "network"
            ? bn
              ? "ভয়েসের জন্য ইন্টারনেট লাগে। সংযোগ দেখে আবার চেষ্টা করুন।"
              : "Voice needs an internet connection. Check it and try again."
            : bn
              ? "ভয়েস এখন কাজ করছে না। লিখে পাঠান।"
              : "Voice isn't working right now. Please type instead.",
      );
    };
    rec.onend = () => {
      recRef.current = null;
      if (wantMicRef.current) {
        // The browser stopped by itself (a long pause or its time limit): carry on listening.
        try {
          startRec(Rec);
          return;
        } catch {
          /* fall through and finish */
        }
      }
      setListening(false);
      const said = heardRef.current.trim();
      heardRef.current = "";
      if (said) send(said, true);
    };
    recRef.current = rec;
    try {
      rec.start();
    } catch {
      wantMicRef.current = false;
      setListening(false);
    }
  }

  // ---- following requests until a donor says yes

  function follow(id: number, l: "en" | "bn") {
    const w = loadWatch().filter((x) => x.id !== id);
    saveWatch([...w, { id, lang: l, status: null, since: Date.now() }]);
    setTimeout(() => checkWatched(), 2500);
  }

  const checkWatched = useCallback(async () => {
    const list = loadWatch();
    if (!list.length) return;
    const keep: Watched[] = [];
    for (const w of list) {
      let r: BloodRequest;
      try {
        r = await api<BloodRequest>(`/requests/${w.id}`);
      } catch {
        keep.push(w);
        continue;
      }
      if (r.status !== w.status) {
        const note = w.status !== null || r.status !== "PARSED" ? progressNote(r, w.lang) : null;
        if (note) {
          const id = nextId.current++;
          setMsgs((m) => [...m, { id, role: "bot", text: note.text, actions: note.actions, lang: w.lang }]);
          if (note.big) {
            setOpen(true); // a donor said yes: show it right away
            if (localStorage.getItem("rd_chat_voice") === "1") speakRef.current?.(id, note.text, w.lang);
          } else setUnread(true);
          window.dispatchEvent(new Event("rd:data-changed"));
        }
      }
      if (!DONE.has(r.status)) keep.push({ ...w, status: r.status });
    }
    saveWatch(keep);
  }, []);

  useEffect(() => {
    if (!user) return;
    checkWatched();
    const t = setInterval(checkWatched, 8000);
    return () => clearInterval(t);
  }, [user, checkWatched]);

  function changeMode(m: BotMode) {
    saveSettings({ ...loadSettings(), botMode: m });
  }

  function reset() {
    stopSpeaking();
    setMsgs([greeting()]);
    setState({});
    setSugg(starters());
  }

  if (path.startsWith("/login") || path.startsWith("/auth")) return null;

  return (
    <>
      {acting && acting.style !== "quiet" && (
        <div
          data-agent-ignore
          role="status"
          className="agent-pill fixed bottom-[104px] left-1/2 z-[2147483001] flex w-[min(92vw,440px)] -translate-x-1/2 items-center gap-3 rounded-full bg-inverse-surface py-2 pl-2 pr-2 text-inverse-on-surface shadow-elev-3 md:bottom-6"
        >
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary">
            <BloodDrop size={22} level={90} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-label-l">{acting.say || (cbn ? "কাজ করছি…" : "Working…")}</span>
            <span className="block text-body-s opacity-75">
              {acting.waiting
                ? cbn
                  ? `আপনার পালা · ধাপ ${acting.i + 1}/${acting.n}`
                  : `Your turn · step ${acting.i + 1} of ${acting.n}`
                : cbn
                  ? `ধাপ ${acting.i + 1}/${acting.n} · সহকারী ওয়েবসাইট চালাচ্ছে`
                  : `Step ${acting.i + 1} of ${acting.n} · the assistant is using the site`}
            </span>
          </span>
          {acting.waiting && (
            <button onClick={() => controlRef.current.doIt?.()} className="state-layer press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 text-label-l text-on-primary">
              <Icon name="sparkle" size={18} />
              {cbn ? "আমার হয়ে করো" : "Do it for me"}
            </button>
          )}
          <button
            onClick={() => stopRef.current?.abort()}
            className="state-layer press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-inverse-on-surface/15 px-4 text-label-l"
          >
            <Icon name="stop" size={18} />
            {cbn ? "থামুন" : "Stop"}
          </button>
        </div>
      )}

      {!open && (!acting || acting.style === "quiet") && (
        <button
          data-agent-ignore
          onClick={() => setOpen(true)}
          aria-label={bn ? "সহকারী খুলুন" : "Open the assistant"}
          className="state-layer press glow anim-scale fixed bottom-[104px] right-4 z-[60] grid h-16 w-16 place-items-center rounded-xl bg-primary text-on-primary shadow-elev-3 md:bottom-6 md:right-6"
        >
          <Icon name="forum" size={28} />
          {unread && <span className="absolute right-2 top-2 h-3 w-3 rounded-full border-2 border-primary bg-on-primary" />}
        </button>
      )}

      {open && (!acting || acting.style === "quiet") && (
        <section
          data-agent-ignore
          role="dialog"
          aria-label={bn ? "রক্তদূত সহকারী" : "RoktoDoot assistant"}
          className="chat-open fixed inset-x-0 bottom-0 top-[72px] z-[70] flex flex-col overflow-hidden rounded-t-xl bg-surface-container-low shadow-elev-3 sm:inset-x-auto sm:bottom-6 sm:right-6 sm:top-auto sm:h-[640px] sm:max-h-[calc(100dvh-112px)] sm:w-[420px] sm:rounded-xl"
        >
          <header className="relative flex items-center gap-2 overflow-hidden bg-gradient-to-r from-primary to-[#8C1D18] px-4 py-3 text-on-primary">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-on-primary/15">
              <BloodDrop size={26} level={busy || listening ? 95 : 70} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-title-m">{bn ? "রক্তদূত সহকারী" : "RoktoDoot assistant"}</p>
              <div className="mt-0.5 flex min-w-0 items-center gap-2">
                <span className="relative shrink-0">
                  <select
                    value={botMode}
                    onChange={(e) => changeMode(e.target.value as BotMode)}
                    aria-label={bn ? "সহকারীর মোড" : "Assistant mode"}
                    title={bn ? "সহকারী কতটা নিজে করবে" : "How much the assistant does by itself"}
                    className="h-7 cursor-pointer appearance-none rounded-full border border-on-primary/30 bg-on-primary/15 pl-2.5 pr-6 text-label-m text-on-primary outline-none [&>option]:text-on-surface"
                  >
                    <option value="auto">{bn ? "অটো" : "Auto"}</option>
                    <option value="ask">{bn ? "আগে জিজ্ঞেস" : "Ask first"}</option>
                    <option value="guide">{bn ? "দেখিয়ে দাও" : "Guide me"}</option>
                    <option value="manual">{bn ? "ম্যানুয়াল" : "Manual"}</option>
                  </select>
                  <Icon name="chevron_right" size={16} className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 rotate-90" />
                </span>
                <span className="flex min-w-0 items-center gap-1.5 truncate text-body-s opacity-90">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${listening ? "animate-pulse bg-[#FFB4AB]" : "bg-[#7CF29A]"}`} />
                  <span className="truncate">
                    {listening ? (bn ? "শুনছি…" : "listening…") : busy ? (bn ? "লিখছে…" : "typing…") : acting ? (bn ? "কাজ করছে…" : "working…") : speakingId !== null ? (bn ? "বলছে…" : "speaking…") : bn ? "অনলাইন" : "online"}
                  </span>
                </span>
              </div>
            </div>
            {canSpeak && (
              <button
                onClick={toggleSpeak}
                aria-pressed={speakOn}
                title={speakOn ? (bn ? "উত্তর পড়ে শোনানো চালু" : "Reading replies aloud") : bn ? "উত্তর পড়ে শোনানো বন্ধ" : "Replies are silent"}
                aria-label={speakOn ? (bn ? "উত্তর পড়ে শোনানো বন্ধ করুন" : "Stop reading replies aloud") : bn ? "উত্তর পড়ে শোনান" : "Read replies aloud"}
                className={`state-layer grid h-10 w-10 place-items-center rounded-full ${speakOn ? "bg-on-primary/20" : ""}`}
              >
                <Icon name={speakOn ? "volume_up" : "volume_off"} size={22} />
              </button>
            )}
            <button onClick={reset} className="state-layer grid h-10 w-10 place-items-center rounded-full" aria-label={bn ? "নতুন কথোপকথন" : "New conversation"}>
              <Icon name="history" size={22} />
            </button>
            <button onClick={() => setOpen(false)} className="state-layer grid h-10 w-10 place-items-center rounded-full" aria-label={bn ? "বন্ধ করুন" : "Close"}>
              <Icon name="close" size={22} />
            </button>
          </header>

          {!user ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
              <BloodDrop size={90} level={60} />
              <p className="text-title-m text-on-surface">{bn ? "সহকারী ব্যবহার করতে সাইন ইন করুন" : "Sign in to use the assistant"}</p>
              <p className="text-body-m text-on-surface-variant">
                {bn ? "এটি আপনার হয়ে অনুরোধ পাঠায় ও প্রোফাইল বানায়, তাই কে আপনি জানা দরকার।" : "It sends requests and saves your profile for you, so it needs to know who you are."}
              </p>
              <Link
                href={`/login?next=${encodeURIComponent(path)}`}
                onClick={() => setOpen(false)}
                className="state-layer press inline-flex h-12 items-center rounded-full bg-primary px-6 text-label-l text-on-primary"
              >
                {bn ? "সাইন ইন" : "Sign in"}
              </Link>
            </div>
          ) : (
            <>
              <div ref={listRef} className="thin-scroll flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
                {msgs.map((m) =>
                  m.role === "bot" ? (
                    <div key={m.id} className="bubble-in-left flex items-end gap-2">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary-container text-primary">
                        <Icon name="bloodtype" size={18} />
                      </span>
                      <div className="max-w-[85%]">
                        <div
                          className={`relative whitespace-pre-line break-words rounded-lg rounded-bl-xs bg-surface-container-lowest px-4 py-2.5 text-body-m text-on-surface shadow-elev-1 ${canSpeak ? "pr-10" : ""} ${
                            speakingId === m.id ? "ring-2 ring-primary/40" : ""
                          }`}
                        >
                          {m.text}
                          {canSpeak && (
                            <button
                              onClick={() => (speakingId === m.id ? stopSpeaking() : speak(m.id, m.text, m.lang ?? (bn ? "bn" : "en")))}
                              aria-label={speakingId === m.id ? (bn ? "থামান" : "Stop reading") : bn ? "শুনুন" : "Read aloud"}
                              className={`state-layer absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-full ${
                                speakingId === m.id ? "bg-primary text-on-primary" : "text-on-surface-variant"
                              }`}
                            >
                              <Icon name={speakingId === m.id ? "stop" : "volume_up"} size={16} />
                            </button>
                          )}
                        </div>
                        {!!m.steps?.some((st) => st.status !== "skipped") && (
                          <ol className="mt-2 space-y-1 rounded-lg border border-outline-variant/70 bg-surface px-3 py-2" aria-label={m.lang === "bn" ? "ওয়েবসাইটে যা করেছি" : "What I did on the website"}>
                            {m.steps.map((st, k) => st.status === "skipped" ? null : (
                              <li key={k} className={`flex items-center gap-2 text-body-s ${st.status === "todo" ? "text-on-surface-variant/70" : "text-on-surface"}`}>
                                <span
                                  className={`grid h-5 w-5 shrink-0 place-items-center rounded-full ${
                                    st.status === "done"
                                      ? "check-pop bg-success text-on-success"
                                      : st.status === "failed"
                                        ? "bg-error text-on-error"
                                        : st.status === "doing"
                                          ? "border-2 border-primary border-t-transparent step-spin"
                                          : "border border-outline-variant"
                                  }`}
                                >
                                  {st.status === "done" && <Icon name="check" size={14} />}
                                  {st.status === "failed" && <Icon name="close" size={14} />}
                                </span>
                                <span>{st.say}</span>
                              </li>
                            ))}
                          </ol>
                        )}
                        {!!m.actions?.length && (
                          <div className="mt-2 flex flex-wrap gap-2">
                            {m.actions.map((a) =>
                              a.href.startsWith("tel:") ? (
                                <a key={a.href} href={a.href} className="state-layer press inline-flex min-h-9 items-center gap-1.5 rounded-full bg-success px-3 py-1 text-label-l text-on-success">
                                  <Icon name="call" size={16} />
                                  {a.label}
                                </a>
                              ) : (
                                <Link
                                  key={a.href}
                                  href={a.href}
                                  className="state-layer press inline-flex min-h-9 items-center gap-1.5 rounded-full border border-outline bg-surface px-3 py-1 text-label-l text-primary"
                                >
                                  {a.label}
                                  <Icon name="arrow_back" size={16} className="rotate-180" />
                                </Link>
                              ),
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="bubble-in-right flex justify-end">
                      <div className="max-w-[85%] whitespace-pre-line break-words rounded-lg rounded-br-xs bg-primary px-4 py-2.5 text-body-m text-on-primary shadow-elev-1">
                        {m.voice && <Icon name="mic" size={14} className="mr-1 inline-block -translate-y-px opacity-80" />}
                        {m.text}
                      </div>
                    </div>
                  ),
                )}
                {busy && (
                  <div className="bubble-in-left flex items-end gap-2">
                    <span className="grid h-8 w-8 place-items-center rounded-full bg-primary-container text-primary">
                      <Icon name="bloodtype" size={18} />
                    </span>
                    <div className="flex gap-1 rounded-lg rounded-bl-xs bg-surface-container-lowest px-4 py-3.5 shadow-elev-1">
                      <span className="typing-dot h-2 w-2 rounded-full bg-primary" />
                      <span className="typing-dot h-2 w-2 rounded-full bg-primary" />
                      <span className="typing-dot h-2 w-2 rounded-full bg-primary" />
                    </div>
                  </div>
                )}
              </div>

              {!!sugg.length && !busy && !listening && (
                <div className="stagger thin-scroll flex gap-2 overflow-x-auto px-4 pb-2">
                  {sugg.map((s) => (
                    <button
                      key={s}
                      onClick={() => send(s)}
                      className="state-layer press shrink-0 rounded-full border border-outline-variant bg-surface px-3 py-1.5 text-label-l text-on-surface-variant transition-colors hover:border-primary hover:text-primary"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}

              {(listening || micError || talking) && (
                <div
                  role="status"
                  className={`anim-fade mx-4 mb-2 flex items-center gap-3 rounded-lg px-4 py-2.5 text-body-m ${
                    micError ? "bg-error-container text-on-error-container" : "bg-primary-container text-on-primary-container"
                  }`}
                >
                  {listening ? (
                    <span className="flex h-6 items-end gap-0.5" aria-hidden>
                      {[0, 1, 2, 3, 4].map((i) => (
                        <span key={i} className="voice-bar w-1 rounded-full bg-primary" style={{ animationDelay: `${i * 0.12}s` }} />
                      ))}
                    </span>
                  ) : (
                    <Icon name="info" size={18} />
                  )}
                  <span className="flex-1">{micError ||
                      (talking && !listening
                        ? micLang === "bn"
                          ? "উত্তর দিচ্ছি… তারপর আবার শুনব। শেষ করতে মাইকে চাপুন।"
                          : "Answering… then I'll listen again. Tap the mic to end."
                        : talking
                        ? micLang === "bn"
                          ? "কথোপকথন চলছে। বলুন… থামলেই পাঠাব, উত্তর দিয়ে আবার শুনব। শেষ করতে মাইকে চাপুন।"
                          : "Conversation on. Talk… I send when you pause and listen again after I answer. Tap the mic to end."
                        : micLang === "bn"
                          ? "বাংলায় বলুন… শেষ হলে মাইকে আবার চাপুন, পাঠিয়ে দেব"
                          : "Speak in English… tap the mic again to send")}</span>
                  {micError && (
                    <button onClick={() => setMicError("")} aria-label="Dismiss" className="state-layer grid h-8 w-8 place-items-center rounded-full">
                      <Icon name="close" size={18} />
                    </button>
                  )}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  send(text);
                }}
                className="flex items-end gap-2 border-t border-outline-variant/60 bg-surface-container-lowest p-3 pb-[max(12px,env(safe-area-inset-bottom))]"
              >
                <textarea
                  ref={inputRef}
                  rows={1}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      send(text);
                    }
                  }}
                  placeholder={listening ? (bn ? "শুনছি…" : "Listening…") : bn ? "লিখুন বা মাইকে বলুন…" : "Type or tap the mic…"}
                  aria-label={bn ? "বার্তা" : "Message"}
                  className="max-h-32 min-h-12 flex-1 resize-none rounded-lg border border-outline-variant bg-surface px-4 py-3 text-body-l text-on-surface outline-none transition-colors focus:border-primary"
                />
                {canListen && (
                  <button
                    type="button"
                    onClick={() => setMicLang(micLang === "bn" ? "en" : "bn")}
                    disabled={listening}
                    aria-label={micLang === "bn" ? "মাইক বাংলা শুনছে। ইংরেজিতে বদলান" : "Mic listens in English. Switch to Bangla"}
                    title={micLang === "bn" ? "মাইক বাংলা শুনবে" : "The mic listens in English"}
                    className="state-layer press grid h-12 w-11 shrink-0 place-items-center rounded-full border border-outline-variant text-label-l text-on-surface-variant disabled:opacity-50"
                  >
                    {micLang === "bn" ? "বাং" : "EN"}
                  </button>
                )}
                {canListen && (
                  <button
                    type="button"
                    onClick={listen}
                    disabled={busy && !talking}
                    aria-pressed={listening || talking}
                    aria-label={
                      talking
                        ? bn
                          ? "কথোপকথন শেষ করুন"
                          : "End the conversation"
                        : listening
                          ? bn
                            ? "শোনা থামান"
                            : "Stop listening"
                          : botMode === "auto"
                            ? bn
                              ? "কথোপকথন শুরু করুন"
                              : "Start a conversation"
                            : micLang === "bn"
                              ? "কথা বলুন (বাংলা)"
                              : "Speak (English)"
                    }
                    title={
                      botMode === "auto"
                        ? bn
                          ? "অটো মোড: একবার চাপুন, তারপর শুধু কথা বলুন। থামলেই পাঠাব, উত্তর দিয়ে আবার শুনব।"
                          : "Auto mode: tap once and just talk. I send when you pause and listen again after I answer."
                        : micLang === "bn"
                          ? "বাংলায় বলুন। ইংরেজিতে বলতে পাশের EN চাপুন।"
                          : "Speak in English. Tap বাং beside it to speak Bangla."
                    }
                    className={`state-layer press relative grid h-12 w-12 shrink-0 place-items-center rounded-full transition-colors disabled:opacity-40 ${
                      listening ? "mic-live bg-error text-on-error" : talking ? "bg-primary text-on-primary ring-4 ring-primary/25" : "bg-secondary-container text-on-secondary-container"
                    }`}
                  >
                    <Icon name={talking ? (listening ? "mic" : "stop") : listening ? "stop" : "mic"} size={22} />
                  </button>
                )}
                <button
                  type="submit"
                  disabled={!text.trim() || busy}
                  aria-label={bn ? "পাঠান" : "Send"}
                  className="state-layer press grid h-12 w-12 shrink-0 place-items-center rounded-full bg-primary text-on-primary transition-opacity disabled:opacity-40"
                >
                  <Icon name="send" size={22} />
                </button>
              </form>
            </>
          )}
        </section>
      )}
    </>
  );
}
