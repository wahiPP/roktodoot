"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { loadSettings, saveSettings, type Menu } from "@/lib/settings";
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
    if (user.is_donor) {
      d.push({ href: "/donor/inbox", label: t("navInbox"), icon: "inbox", activeIcon: "inbox_fill", match: (p) => p.startsWith("/donor/inbox") });
      d.push({ href: "/donor", label: t("navProfile"), icon: "person", activeIcon: "person_fill", match: (p) => p === "/donor" });
    } else {
      d.push({ href: "/donor", label: t("navDonate"), icon: "bloodtype", activeIcon: "bloodtype", match: (p) => p.startsWith("/donor") });
    }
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
      className={`app-topbar sticky top-0 z-40 border-b bg-surface/85 backdrop-blur-md transition-[background-color,box-shadow,border-color] duration-300 ${
        scrolled ? "appbar-scrolled border-transparent" : "border-outline-variant/50"
      }`}
    >
      <div className="flex h-20 items-center gap-2 px-3 sm:gap-3 sm:px-5 md:px-8">
        <button
          onClick={() => window.dispatchEvent(new Event("rd:open-menu"))}
          aria-label={lang === "bn" ? "মেনু খুলুন" : "Open menu"}
          className="state-layer press grid h-12 w-12 shrink-0 place-items-center rounded-full text-on-surface md:hidden"
        >
          <Icon name="menu" size={26} />
        </button>
        <Link href="/" className="logo-beat hidden items-center gap-3 sm:flex md:hidden">
          <Logo size={40} />
        </Link>
        <span className="topbar-title truncate text-headline-s font-medium tracking-tight text-on-surface">
          {t("appName")}
          <span className="ml-2 hidden align-middle text-title-m font-normal text-primary sm:inline" lang="bn">
            {lang === "en" ? "রক্তদূত" : "RoktoDoot"}
          </span>
        </span>
        <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
          <button
            data-agent="nav.lang"
            onClick={() => setLang(lang === "en" ? "bn" : "en")}
            aria-label={lang === "en" ? "বাংলায় দেখুন" : "Switch to English"}
            className="state-layer press group inline-flex h-12 min-w-12 items-center justify-center gap-2 rounded-full px-3 text-title-s text-on-surface-variant sm:px-4"
          >
            <Icon name="translate" size={24} className="transition-transform duration-500 group-hover:rotate-[360deg]" />
            <span key={lang} className="anim-fade hidden sm:inline">
              {lang === "en" ? "বাংলা" : "English"}
            </span>
          </button>
          <ModeToggle />
          {user && (
            <IconButton
              className="hidden sm:grid"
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

/** Quick switch between light and dark; the new look spreads from the button. */
function ModeToggle() {
  const { lang } = useLang();
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const read = () => setDark(document.documentElement.dataset.scheme === "dark");
    read();
    window.addEventListener("rd:settings", read);
    return () => window.removeEventListener("rd:settings", read);
  }, []);
  return (
    <button
      data-agent="nav.mode"
      data-state={dark ? "dark" : "light"}
      onClick={(e) => {
        const s = loadSettings();
        saveSettings({ ...s, mode: dark ? "light" : "dark" }, { x: e.clientX, y: e.clientY });
      }}
      aria-label={dark ? (lang === "bn" ? "লাইট মোড" : "Switch to light mode") : lang === "bn" ? "ডার্ক মোড" : "Switch to dark mode"}
      className="state-layer press grid h-12 w-12 place-items-center rounded-full text-on-surface-variant"
    >
      <span key={dark ? "d" : "l"} className="sun-moon anim-scale grid place-items-center">
        <Icon name={dark ? "light_mode" : "dark_mode"} size={24} />
      </span>
    </button>
  );
}

/** The user's chosen desktop menu style, kept in step with Settings. */
function useMenu() {
  const [menu, setMenu] = useState<Menu>("rail");
  useEffect(() => {
    const read = () => setMenu(loadSettings().menu);
    read();
    window.addEventListener("rd:settings", read);
    return () => window.removeEventListener("rd:settings", read);
  }, []);
  return menu;
}

function initialsOf(name?: string | null, email?: string | null) {
  return (name || email || "?")
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

/**
 * Navigation.
 * Phones: a floating rounded dock at the bottom, plus a drawer that slides in from the ☰ button.
 * Tablets and desktop: a floating side menu in one of three styles (Settings › Menu style):
 * a compact rail, a wide sidebar, or a frosted-glass sidebar. The look is driven by CSS
 * (data-menu on <html>), so the right menu shows from the first paint.
 */
export function Navigation() {
  const items = useDestinations();
  const path = usePathname();
  const { lang } = useLang();
  const { user } = useAuth();
  const menu = useMenu();
  const bn = lang === "bn";
  const wide = menu !== "rail";
  const split = user ? 2 : 1;
  const settingsOn = path.startsWith("/settings");

  function toggleWide() {
    const s = loadSettings();
    if (s.menu === "rail") saveSettings({ ...s, menu: s.menuWide || "sidebar" });
    else saveSettings({ ...s, menu: "rail", menuWide: s.menu });
  }

  const item = (d: { href: string; label: string; icon: IconName; activeIcon: IconName; on: boolean; spin?: boolean }) => (
    <Link key={d.href} href={d.href} aria-current={d.on ? "page" : undefined} title={wide ? undefined : d.label} className="snav-item group">
      <span className="snav-icon">
        {d.on && <span className="snav-pill anim-indicator" />}
        <Icon
          name={d.on ? d.activeIcon : d.icon}
          size={26}
          className={`relative ${d.spin ? "transition-transform duration-700 ease-emphasized group-hover:rotate-90" : "transition-transform duration-200 group-hover:scale-110"}`}
        />
      </span>
      <span className="snav-label">{d.label}</span>
    </Link>
  );

  return (
    <>
      {/* Phones: floating dock */}
      <nav aria-label="Main" className="dock md:hidden">
        {items.slice(0, 5).map((d) => {
          const on = d.match(path);
          return (
            <Link key={d.href} href={d.href} aria-current={on ? "page" : undefined} className="dock-item">
              <Icon name={on ? d.activeIcon : d.icon} size={24} />
              <span className="max-w-full truncate px-1 text-[0.72rem] font-semibold leading-none">{d.label}</span>
            </Link>
          );
        })}
      </nav>
      <Drawer items={items} />

      {/* Tablets and desktop: floating side menu */}
      <nav aria-label="Main" className="side-nav hidden md:flex">
        <div className="snav-head">
          <Link href="/" className="logo-beat shrink-0" aria-label={bn ? "হোম" : "Home"}>
            <Logo size={48} />
          </Link>
          <span className="snav-brand">
            <span className="block text-title-l font-bold tracking-tight text-on-surface">RoktoDoot</span>
            <span className="block text-body-m text-on-surface-variant" lang="bn">
              রক্তদূত
            </span>
          </span>
          <button onClick={toggleWide} aria-label={wide ? (bn ? "মেনু ছোট করুন" : "Collapse menu") : bn ? "মেনু বড় করুন" : "Expand menu"} className="snav-toggle state-layer press">
            <Icon name={wide ? "chevron_left" : "chevron_right"} size={20} />
          </button>
        </div>

        {user && (
          <Link href="/request/new" className="snav-new state-layer press" title={wide ? undefined : bn ? "নতুন অনুরোধ" : "New request"}>
            <Icon name="add" size={26} />
            <span className="snav-label">{bn ? "নতুন অনুরোধ" : "New request"}</span>
          </Link>
        )}

        <p className="snav-section">{bn ? "মূল" : "Main"}</p>
        {items.slice(0, split).map((d) => item({ ...d, on: d.match(path) }))}
        {items.length > split && <p className="snav-section">{user ? (bn ? "আপনার" : "You") : bn ? "যোগ দিন" : "Join"}</p>}
        {items.slice(split).map((d) => item({ ...d, on: d.match(path) }))}

        <div className="mt-auto" />
        {item({ href: "/settings", label: bn ? "সেটিংস" : "Settings", icon: "settings", activeIcon: "settings", on: settingsOn, spin: true })}
        {user && (
          <Link href="/settings" className="snav-user" title={wide ? undefined : user.name || user.email || ""}>
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary text-title-s font-bold text-on-primary">{initialsOf(user.name, user.email)}</span>
            <span className="snav-label min-w-0">
              <span className="block truncate text-title-s text-on-surface">{user.name || user.email}</span>
              <span className="block truncate text-body-s text-on-surface-variant">{user.is_donor ? (bn ? "রক্তদাতা" : "Donor") : bn ? "সদস্য" : "Member"}</span>
            </span>
          </Link>
        )}
      </nav>
    </>
  );
}

/** Phone drawer: slides in from the left over a dimmed page. */
function Drawer({ items }: { items: Destination[] }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const router = useRouter();
  const { lang } = useLang();
  const { user, signOut } = useAuth();
  const closeRef = useRef<HTMLButtonElement>(null);
  const bn = lang === "bn";

  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener("rd:open-menu", on);
    return () => window.removeEventListener("rd:open-menu", on);
  }, []);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", key);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", key);
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open) return null;
  const all = [...items, { href: "/settings", label: bn ? "সেটিংস" : "Settings", icon: "settings" as IconName, activeIcon: "settings" as IconName, match: (p: string) => p.startsWith("/settings") }];
  return (
    <div className="fixed inset-0 z-[90] md:hidden" role="dialog" aria-modal="true" aria-label={bn ? "মেনু" : "Menu"}>
      <button aria-label={bn ? "মেনু বন্ধ করুন" : "Close menu"} tabIndex={-1} onClick={() => setOpen(false)} className="drawer-scrim absolute inset-0 bg-scrim/40" />
      <nav className="drawer-panel absolute bottom-2.5 left-2.5 top-2.5 flex w-[min(300px,85vw)] flex-col gap-1 overflow-y-auto bg-surface-container-lowest px-3 pb-3 pt-5 shadow-elev-3">
        <div className="mb-3 flex items-center gap-3 px-2">
          <Logo size={44} />
          <span className="min-w-0 flex-1">
            <span className="block text-title-l font-bold tracking-tight">RoktoDoot</span>
            <span className="block text-body-m text-on-surface-variant" lang="bn">
              রক্তদূত
            </span>
          </span>
          <button ref={closeRef} onClick={() => setOpen(false)} aria-label={bn ? "মেনু বন্ধ করুন" : "Close menu"} className="state-layer press grid h-11 w-11 place-items-center rounded-full bg-surface-container text-on-surface-variant">
            <Icon name="close" size={22} />
          </button>
        </div>
        {user && (
          <Link href="/request/new" className="drawer-item mb-2 bg-primary text-on-primary shadow-elev-1">
            <Icon name="add" size={24} />
            {bn ? "নতুন অনুরোধ" : "New request"}
          </Link>
        )}
        <div className="stagger flex flex-col gap-1">
          {all.map((d) => {
            const on = d.match(path);
            return (
              <Link key={d.href} href={d.href} aria-current={on ? "page" : undefined} className={`drawer-item ${on ? "bg-secondary-container text-on-secondary-container" : "text-on-surface-variant"}`}>
                <Icon name={on ? d.activeIcon : d.icon} size={24} />
                {d.label}
              </Link>
            );
          })}
        </div>
        <div className="mt-auto" />
        {user && (
          <div className="mt-4 flex items-center gap-3 rounded-[22px] bg-surface-container p-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary text-title-s font-bold text-on-primary">{initialsOf(user.name, user.email)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-title-s">{user.name || user.email}</span>
              <span className="block truncate text-body-s text-on-surface-variant">{user.is_donor ? (bn ? "রক্তদাতা" : "Donor") : bn ? "সদস্য" : "Member"}</span>
            </span>
            <button
              onClick={async () => {
                await signOut();
                setOpen(false);
                router.push("/");
              }}
              aria-label={bn ? "সাইন আউট" : "Sign out"}
              className="state-layer press grid h-11 w-11 place-items-center rounded-full text-on-surface-variant"
            >
              <Icon name="logout" size={22} />
            </button>
          </div>
        )}
      </nav>
    </div>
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
