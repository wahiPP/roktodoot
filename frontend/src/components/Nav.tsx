"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon, type IconName } from "./Icon";
import { IconButton } from "./md";
import { useAuth, useLang } from "./Providers";

export function Logo({ size = 32 }: { size?: number }) {
  return (
    <span className="grid place-items-center rounded-md bg-gradient-to-br from-primary to-[#7d1d16] text-on-primary shadow-elev-1" style={{ width: size, height: size }}>
      <Icon name="bloodtype" size={size * 0.7} />
    </span>
  );
}

interface Destination {
  href: string;
  label: string;
  icon: IconName;
  activeIcon: IconName;
  match: (p: string) => boolean;
}

function useDestinations(): Destination[] {
  const { user } = useAuth();
  const { t } = useLang();
  const d: Destination[] = [{ href: "/", label: t("navHome"), icon: "home", activeIcon: "home_fill", match: (p) => p === "/" || p.startsWith("/request/") }];
  if (user) {
    d.push({ href: "/requests", label: t("myRequests"), icon: "list", activeIcon: "list_fill", match: (p) => p.startsWith("/requests") });
    d.push({
      href: user.is_donor ? "/donor/inbox" : "/donor",
      label: t("navDonate"),
      icon: "inbox",
      activeIcon: "inbox_fill",
      match: (p) => p.startsWith("/donor"),
    });
    d.push({ href: "/notifications", label: t("alerts"), icon: "bell", activeIcon: "bell_fill", match: (p) => p.startsWith("/notifications") });
    if (user.role === "admin") d.push({ href: "/admin", label: t("admin"), icon: "admin", activeIcon: "admin_fill", match: (p) => p.startsWith("/admin") });
  } else {
    d.push({ href: "/login?next=/donor", label: t("navDonate"), icon: "inbox", activeIcon: "inbox_fill", match: (p) => p.startsWith("/donor") });
    d.push({ href: "/login", label: t("signIn"), icon: "login", activeIcon: "login", match: (p) => p.startsWith("/login") });
  }
  return d;
}

/** M3 small top app bar. */
export function TopAppBar() {
  const { user, signOut } = useAuth();
  const { t, lang, setLang } = useLang();
  const router = useRouter();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <header
      className={`sticky top-0 z-40 border-b bg-surface/85 backdrop-blur-md transition-[background-color,box-shadow,border-color] duration-300 md:pl-20 ${
        scrolled ? "appbar-scrolled border-transparent" : "border-outline-variant/50"
      }`}
    >
      <div className="flex h-16 items-center gap-3 px-4 md:px-6">
        <Link href="/" className="logo-beat flex items-center gap-3 md:hidden">
          <Logo />
        </Link>
        <span className="text-title-l font-medium tracking-tight text-on-surface">{t("appName")}</span>
        <div className="ml-auto flex items-center gap-1">
          <button
            onClick={() => setLang(lang === "en" ? "bn" : "en")}
            className="state-layer press group inline-flex h-10 items-center gap-2 rounded-full px-3 text-label-l text-on-surface-variant"
          >
            <Icon name="translate" size={20} className="transition-transform duration-500 group-hover:rotate-[360deg]" />
            <span key={lang} className="anim-fade">
              {lang === "en" ? "বাংলা" : "English"}
            </span>
          </button>
          {user && (
            <IconButton
              icon="logout"
              label={t("signOut")}
              onClick={async () => {
                await signOut();
                router.push("/");
              }}
            />
          )}
        </div>
      </div>
    </header>
  );
}

/** M3 navigation bar (phones) and navigation rail (tablets and desktop). */
export function Navigation() {
  const items = useDestinations();
  const path = usePathname();
  return (
    <>
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 flex h-20 border-t border-outline-variant/40 bg-surface-container/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
        {items.map((d) => {
          const on = d.match(path);
          return (
            <Link key={d.href} href={d.href} aria-current={on ? "page" : undefined} className="group flex flex-1 flex-col items-center justify-center gap-1">
              <span className="relative grid h-8 w-16 place-items-center">
                {on && <span className="anim-indicator absolute inset-0 rounded-full bg-secondary-container" />}
                <span className={`state-layer relative grid h-8 w-16 place-items-center rounded-full transition-transform duration-200 group-active:scale-90 ${on ? "text-on-secondary-container" : "text-on-surface-variant"}`}>
                  <Icon name={on ? d.activeIcon : d.icon} />
                </span>
              </span>
              <span className={`text-label-m ${on ? "text-on-surface" : "text-on-surface-variant"}`}>{d.label}</span>
            </Link>
          );
        })}
      </nav>

      <nav aria-label="Main" className="fixed inset-y-0 left-0 z-50 hidden w-20 flex-col items-center gap-3 border-r border-outline-variant/50 bg-surface-container-low pt-3 md:flex">
        <Link href="/" className="logo-beat mb-6 mt-1">
          <Logo size={40} />
        </Link>
        {items.map((d) => {
          const on = d.match(path);
          return (
            <Link key={d.href} href={d.href} aria-current={on ? "page" : undefined} className="group flex w-full flex-col items-center gap-1">
              <span className="relative grid h-8 w-14 place-items-center">
                {on && <span className="anim-indicator absolute inset-0 rounded-full bg-secondary-container" />}
                <span className={`state-layer relative grid h-8 w-14 place-items-center rounded-full transition-transform duration-200 group-active:scale-90 ${on ? "text-on-secondary-container" : "text-on-surface-variant"}`}>
                  <Icon name={on ? d.activeIcon : d.icon} />
                </span>
              </span>
              <span className={`text-center text-label-m ${on ? "text-on-surface" : "text-on-surface-variant"}`}>{d.label}</span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}

/** Kept for older imports. */
export function Nav() {
  return (
    <>
      <TopAppBar />
      <Navigation />
    </>
  );
}
