"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, getToken, setToken, setTokenRefresher } from "@/lib/api";
import { translate, type Lang, type MsgKey } from "@/lib/i18n";
import { supabase } from "@/lib/supabase";
import type { User } from "@/lib/types";

interface AuthState {
  user: User | null;
  loading: boolean;
  refresh: () => Promise<void>;
  signInWithToken: (token: string) => Promise<void>;
  signOut: () => Promise<void>;
}

interface LangState {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (k: MsgKey) => string;
}

const AuthCtx = createContext<AuthState | null>(null);
const LangCtx = createContext<LangState | null>(null);

export function Providers({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [lang, setLangState] = useState<Lang>("en");

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      setUser(await api<User>("/me"));
    } catch {
      setToken(null);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const signInWithToken = useCallback(
    async (token: string) => {
      setToken(token);
      await refresh();
    },
    [refresh],
  );

  const signOut = useCallback(async () => {
    await supabase()?.auth.signOut();
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("rd_lang");
      if (saved === "bn" || saved === "en") setLangState(saved);
    } catch {
      /* ignore */
    }
    // Sign in once: the Google (Supabase) session is kept in this browser and refreshed
    // automatically, and our token follows it, so a reload or a new day keeps you signed in.
    const sb = supabase();
    let sub: ReturnType<NonNullable<typeof sb>["auth"]["onAuthStateChange"]> | undefined;
    if (sb) {
      setTokenRefresher(async () => {
        const { data } = await sb.auth.refreshSession();
        return data.session?.access_token ?? null;
      });
      sub = sb.auth.onAuthStateChange((event, session) => {
        if (session?.access_token && (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION")) {
          const changed = session.access_token !== getToken();
          setToken(session.access_token);
          if (changed && event !== "TOKEN_REFRESHED") refresh();
        }
      });
      // getSession() refreshes an expired session before we ask the backend who we are.
      sb.auth
        .getSession()
        .then(({ data }) => {
          if (data.session?.access_token) setToken(data.session.access_token);
        })
        .finally(refresh);
    } else {
      refresh();
    }
    return () => {
      sub?.data.subscription.unsubscribe();
      setTokenRefresher(null);
    };
  }, [refresh]);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = (l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem("rd_lang", l);
    } catch {
      /* ignore */
    }
  };

  return (
    <AuthCtx.Provider value={{ user, loading, refresh, signInWithToken, signOut }}>
      <LangCtx.Provider value={{ lang, setLang, t: (k) => translate(k, lang) }}>{children}</LangCtx.Provider>
    </AuthCtx.Provider>
  );
}

export function useAuth(): AuthState {
  const c = useContext(AuthCtx);
  if (!c) throw new Error("useAuth outside Providers");
  return c;
}

export function useLang(): LangState {
  const c = useContext(LangCtx);
  // Fallback lets components render in isolation (unit tests).
  return c ?? { lang: "en", setLang: () => {}, t: (k) => translate(k, "en") };
}
