"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { BloodTag } from "@/components/BloodTag";
import {
  AnimatedNumber,
  Button,
  Card,
  PageTitle,
  Snackbar,
  Switch,
  TextField,
} from "@/components/md";
import { GroupPicker } from "@/components/ParsedDetailsForm";
import { useAuth, useLang } from "@/components/Providers";
import { RequireAuth } from "@/components/RequireAuth";
import { api, ApiError } from "@/lib/api";
import type { DonorProfile } from "@/lib/types";

const LocationPicker = dynamic(() => import("@/components/LocationPicker"), {
  ssr: false,
  loading: () => (
    <div className="skeleton h-72 w-full rounded-none sm:h-96 lg:h-[calc(100dvh-220px)] lg:min-h-[420px]" />
  ),
});

function DonorPage() {
  const { user, refresh } = useAuth();
  const { t, lang } = useLang();
  const [profile, setProfile] = useState<DonorProfile | null>(null);
  const [group, setGroup] = useState("");
  const [area, setArea] = useState("");
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [last, setLast] = useState("");
  const [pos, setPos] = useState<{ lat: number; lng: number } | null>(null);
  const [consent, setConsent] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  // Map helpers: area name looked up from the map, and the device's location.
  const [areaState, setAreaState] = useState<
    "idle" | "loading" | "filled" | "failed"
  >("idle");
  const [areaFlash, setAreaFlash] = useState(0);
  const [focus, setFocus] = useState(0);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoMsg, setGeoMsg] = useState("");
  // Registered donors see their profile; the form opens only to edit it.
  const [editing, setEditing] = useState(false);
  const lookupId = useRef(0);

  const lookupArea = useCallback(
    async (lat: number, lng: number) => {
      const id = ++lookupId.current;
      setAreaState("loading");
      try {
        const r = await api<{ area: string }>(
          `/geo/reverse?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&lang=${lang}`,
        );
        if (id !== lookupId.current) return; // a newer tap won
        if (r.area) {
          setArea(r.area);
          setAreaFlash((n) => n + 1);
          setAreaState("filled");
        } else setAreaState("failed");
      } catch {
        if (id === lookupId.current) setAreaState("failed");
      }
    },
    [lang],
  );

  const pick = useCallback(
    (lat: number, lng: number, acc: number | null = null) => {
      setPos({ lat, lng });
      setAccuracy(acc);
      lookupArea(lat, lng);
    },
    [lookupArea],
  );

  // The assistant marks a spot on the map for the person (Chat › "I live in Mirpur").
  useEffect(() => {
    const onPick = (e: Event) => {
      const d = (e as CustomEvent<{ lat: number; lng: number }>).detail;
      if (!d) return;
      pick(d.lat, d.lng);
      setFocus((f) => f + 1);
    };
    window.addEventListener("rd:agent-pick", onPick);
    return () => window.removeEventListener("rd:agent-pick", onPick);
  }, [pick]);

  const locate = useCallback(
    (auto: boolean) => {
      if (!("geolocation" in navigator)) {
        if (!auto)
          setGeoMsg(
            "This browser cannot share your location. Tap the map instead.",
          );
        return;
      }
      setLocating(true);
      setGeoMsg("");
      navigator.geolocation.getCurrentPosition(
        (p) => {
          setLocating(false);
          pick(p.coords.latitude, p.coords.longitude, p.coords.accuracy);
          setFocus((n) => n + 1);
        },
        (err) => {
          setLocating(false);
          if (!auto || err.code !== err.PERMISSION_DENIED)
            setGeoMsg(
              err.code === err.PERMISSION_DENIED
                ? "Location permission is off. Allow it in your browser, or tap the map."
                : "Could not find your location. Tap the map instead.",
            );
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
      );
    },
    [pick],
  );

  // Reload when the assistant changes the profile from the chat window.
  useEffect(() => {
    const reload = () =>
      api<DonorProfile>("/donors/me")
        .then((p) => {
          setProfile(p);
          setGroup(p.blood_group);
          setArea(p.area);
          setLast(p.last_donation_date ?? "");
          setPos({ lat: p.lat, lng: p.lng });
          setConsent(true);
          setEditing(false);
        })
        .catch(() => {});
    window.addEventListener("rd:data-changed", reload);
    return () => window.removeEventListener("rd:data-changed", reload);
  }, []);

  useEffect(() => {
    api<DonorProfile>("/donors/me")
      .then((p) => {
        setProfile(p);
        setGroup(p.blood_group);
        setArea(p.area);
        setLast(p.last_donation_date ?? "");
        setPos({ lat: p.lat, lng: p.lng });
        setFocus((n) => n + 1);
        setConsent(true);
      })
      .catch(async () => {
        // New donor: use the device location straight away unless permission was refused before.
        try {
          const perm = await navigator.permissions?.query({
            name: "geolocation" as PermissionName,
          });
          if (perm?.state === "denied") return;
        } catch {
          /* permissions API not available: just ask */
        }
        locate(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!group) return setError("Choose your blood group.");
    if (!pos)
      return setError("Tap the map to mark roughly where you live or work.");
    try {
      const p = await api<DonorProfile>("/donors", {
        method: "POST",
        body: {
          blood_group: group,
          lat: pos.lat,
          lng: pos.lng,
          area,
          phone,
          last_donation_date: last || null,
          consent,
          available: profile?.available ?? true,
        },
      });
      setProfile(p);
      setEditing(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
      setMsg(
        "Profile saved. You'll only be asked for nearby requests that match your group.",
      );
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save");
    }
  }

  async function toggle(v: boolean) {
    if (!profile) return;
    setProfile(
      await api<DonorProfile>("/donors/me/availability", {
        method: "PATCH",
        body: { available: v },
      }),
    );
    setMsg(
      v
        ? "You're available again."
        : "Paused. You won't be contacted until you turn this back on.",
    );
  }

  async function remove() {
    if (
      !window.confirm(
        "Delete your donor profile and phone number? You will not be contacted again.",
      )
    )
      return;
    await api("/donors/me", { method: "DELETE" });
    setProfile(null);
    setGroup("");
    setPos(null);
    setConsent(false);
    setMsg("Your donor data has been deleted.");
    refresh();
  }

  async function verify() {
    try {
      await api("/me/phone/verify", { method: "POST", body: { code } });
      setMsg("Phone verified.");
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Wrong code");
    }
  }

  const showForm = !profile || editing;

  return (
    <div className="mx-auto w-full max-w-7xl px-5 pb-12 pt-6 sm:px-8 md:px-12 md:pt-10">
      {showForm ? (
        <PageTitle
          supporting={
            profile
              ? "Change anything below and save."
              : "Sign up once. Families never see your name or exact location, and your number is shared only after you say yes."
          }
        >
          {profile
            ? lang === "bn"
              ? "প্রোফাইল সম্পাদনা"
              : "Edit your profile"
            : t("beDonor")}
        </PageTitle>
      ) : (
        profile && (
          <ProfileView
            profile={profile}
            name={user?.name ?? ""}
            phone={user?.phone ?? ""}
            verified={!!user?.phone_verified}
            onToggle={toggle}
            onEdit={() => setEditing(true)}
          />
        )
      )}

      {user?.phone && !user.phone_verified && (
        <Card
          variant="filled"
          className="anim-scale mb-6 bg-tertiary-container p-4 text-on-tertiary-container"
        >
          <p className="flex items-center gap-2 text-title-s">
            <Icon name="verified" size={20} />
            Verify {user.phone}
          </p>
          <p className="mt-1 text-body-m">
            Verified donors are trusted more by families. Demo code: 123456
          </p>
          <div className="mt-3 flex items-start gap-2">
            <TextField
              label="Code"
              inputMode="numeric"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              labelBg="bg-tertiary-container"
              className="w-40"
            />
            <Button className="mt-2" onClick={verify}>
              Verify
            </Button>
          </div>
        </Card>
      )}

      {showForm && (
        <form
          onSubmit={save}
          className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-8"
        >
          <div className="stagger order-2 space-y-6 lg:order-1">
            <fieldset data-agent="donor.group">
              <legend className="text-title-s text-on-surface">
                {t("bloodGroup")}
              </legend>
              <GroupPicker name="g" value={group} onChange={setGroup} />
            </fieldset>

            <div
              key={areaFlash}
              className={areaFlash ? "flash-fill rounded-[4px]" : undefined}
            >
              <TextField
                data-agent="donor.area"
                label="Area name"
                leadingIcon="location"
                value={area}
                onChange={(e) => {
                  setArea(e.target.value);
                  setAreaState("idle");
                }}
                supporting={
                  areaState === "loading"
                    ? "Finding the area name from the map…"
                    : areaState === "filled"
                      ? "Filled in from the map. You can change it."
                      : areaState === "failed"
                        ? "Could not find a name for this spot. Type it in."
                        : "Tap the map or use your location to fill this in."
                }
              />
            </div>
            <TextField
              data-agent="donor.phone"
              label="Phone"
              type="tel"
              leadingIcon="call"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              supporting="01XXXXXXXXX"
            />
            <TextField
              data-agent="donor.last"
              label="Last time you gave blood"
              type="date"
              value={last}
              onChange={(e) => setLast(e.target.value)}
              supporting="Leave empty if you never have"
            />

            <label className="flex cursor-pointer items-start gap-3 rounded-md bg-surface-container-low p-4 text-body-m text-on-surface transition-colors hover:bg-surface-container">
              <input
                data-agent="donor.consent"
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                required
                className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-primary"
              />
              I agree to be contacted for urgent blood requests near me. My
              phone number is shared with a family only after I say yes.
            </label>

            {error && (
              <p role="alert" className="text-body-m text-error">
                {error}
              </p>
            )}
            <Button data-agent="donor.save" type="submit" size="lg" icon="check" full>
              {t("save")}
            </Button>
          </div>

          <div className="anim-enter order-1 lg:order-2">
            <div className="lg:sticky lg:top-24">
              <p className="flex items-center gap-2 text-title-s text-on-surface">
                <Icon name="location" size={20} className="text-primary" />
                Where are you usually?
              </p>
              <p className="mb-3 text-body-m text-on-surface-variant">
                Tap the map. Families only ever see this rounded to about 1 km.
              </p>
              <div data-agent="donor.map" className="relative overflow-hidden rounded-xl border border-outline-variant shadow-elev-1">
                <LocationPicker
                  className="h-72 sm:h-96 lg:h-[calc(100dvh-220px)] lg:min-h-[420px]"
                  lat={pos?.lat ?? null}
                  lng={pos?.lng ?? null}
                  focus={focus}
                  accuracy={accuracy}
                  onPick={(lat, lng) => {
                    pick(lat, lng);
                    window.dispatchEvent(new Event("rd:map-picked"));
                  }}
                />
                <button
                  type="button"
                  onClick={() => locate(false)}
                  disabled={locating}
                  className="state-layer press absolute bottom-8 right-3 z-[500] inline-flex h-12 items-center gap-2 rounded-lg bg-surface-container-lowest px-4 text-label-l text-primary shadow-elev-2 disabled:opacity-70"
                >
                  <Icon
                    name="my_location"
                    size={20}
                    className={locating ? "spin-slow" : ""}
                  />
                  {locating ? "Finding you…" : "Use my location"}
                </button>
              </div>
              {geoMsg ? (
                <p
                  role="status"
                  className="anim-fade mt-2 flex items-center gap-1.5 text-body-s text-error"
                >
                  <Icon name="info" size={16} />
                  {geoMsg}
                </p>
              ) : (
                pos && (
                  <p className="anim-fade mt-2 flex items-center gap-1.5 text-body-s text-on-surface-variant">
                    <Icon name="check" size={16} className="text-success" />
                    {area ? `Location set: ${area}` : "Location set"}
                  </p>
                )
              )}
            </div>
          </div>
        </form>
      )}

      {profile && editing && (
        <div className="mt-6 flex flex-wrap gap-2">
          <Button
            variant="outlined"
            icon="close"
            onClick={() => setEditing(false)}
          >
            {lang === "bn" ? "বাতিল" : "Cancel editing"}
          </Button>
          <Button
            variant="text"
            icon="delete"
            className="!text-error"
            onClick={remove}
          >
            {t("deleteData")}
          </Button>
        </div>
      )}
      <Snackbar message={msg} onClose={() => setMsg("")} />
    </div>
  );
}

function daysUntil(iso: string): number {
  return Math.ceil(
    (new Date(iso + "T00:00:00").getTime() - Date.now()) / 86_400_000,
  );
}

/** The donor's profile at a glance: group, readiness, stats, and quick controls. */
function ProfileView({
  profile,
  name,
  phone,
  verified,
  onToggle,
  onEdit,
}: {
  profile: DonorProfile;
  name: string;
  phone: string;
  verified: boolean;
  onToggle: (v: boolean) => void;
  onEdit: () => void;
}) {
  const { t, lang } = useLang();
  const cooldown = profile.cooldown_days ?? 120;
  const left = profile.next_eligible_date
    ? Math.max(0, daysUntil(profile.next_eligible_date))
    : 0;
  const ready = profile.eligible_now ?? left === 0;
  const pct = ready ? 100 : Math.round(((cooldown - left) / cooldown) * 100);
  const rate = profile.contacted_count
    ? Math.round((profile.accepted_count / profile.contacted_count) * 100)
    : null;
  const R = 52;
  const C = 2 * Math.PI * R;
  const bn = lang === "bn";

  return (
    <div data-agent="donor.view" className="stagger mb-8 grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Card
        variant="filled"
        className="hero-panel relative isolate overflow-hidden bg-primary-container p-6 text-on-primary-container sm:p-8"
      >
        <span
          aria-hidden
          className="blob -right-16 -top-16 h-64 w-64 bg-surface-container-lowest"
        />
        <span
          aria-hidden
          className="blob -bottom-24 left-1/4 h-60 w-60 bg-primary/25 [animation-delay:-6s]"
        />
        <div className="relative flex flex-wrap items-center gap-5">
          <span className="relative">
            <BloodTag group={profile.blood_group} size="xl" />
            <span
              aria-hidden
              className="blood-drip absolute -bottom-3 left-1/2 h-3 w-2 -translate-x-1/2"
            />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-label-l opacity-80">
              {bn ? "রক্তদাতা" : "Donor"} · {profile.label}
            </p>
            <h1 className="text-headline-m font-medium sm:text-headline-l">
              {name || (bn ? "আমার প্রোফাইল" : "My profile")}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-body-l">
              <span className="inline-flex items-center gap-1.5">
                <Icon name="location" size={18} />
                {profile.area || (bn ? "অবস্থান ঠিক করা আছে" : "Location set")}
              </span>
              {phone && (
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="call" size={18} />
                  {phone}
                  {verified && (
                    <Icon name="verified" size={18} className="text-success" />
                  )}
                </span>
              )}
            </p>
          </div>
          <Button
            data-agent="donor.edit"
            variant="tonal"
            icon="edit"
            onClick={onEdit}
            className="w-full bg-surface-container-lowest/70 sm:w-auto"
          >
            {bn ? "সম্পাদনা" : "Edit profile"}
          </Button>
        </div>

        <div className="relative mt-6 flex items-center gap-4 rounded-lg bg-surface-container-lowest/70 p-4 backdrop-blur">
          <span
            className={`grid h-12 w-12 shrink-0 place-items-center rounded-full transition-colors duration-300 ${
              profile.available
                ? "bg-success text-on-success"
                : "bg-surface-container-highest text-on-surface-variant"
            }`}
          >
            <Icon name={profile.available ? "play" : "pause"} size={22} />
          </span>
          <div className="min-w-0 flex-1 text-on-surface">
            <p className="text-title-m">
              {profile.available ? t("available") : t("paused")}
            </p>
            <p className="text-body-m text-on-surface-variant">
              {profile.available
                ? bn
                  ? "কাছে মিলে গেলে আপনাকে জানানো হবে।"
                  : "You'll be asked when someone nearby needs your group."
                : bn
                  ? "চালু না করা পর্যন্ত কেউ আপনাকে জানাবে না।"
                  : "Nobody will contact you until you turn this back on."}
            </p>
          </div>
          <Switch
            agent="donor.available"
            checked={profile.available}
            onChange={onToggle}
            label={t("available")}
          />
        </div>
      </Card>

      <Card
        variant="outlined"
        className="flex flex-col items-center justify-center p-6 text-center sm:p-8"
      >
        <svg viewBox="0 0 128 128" className="h-36 w-36 -rotate-90" aria-hidden>
          <circle
            cx="64"
            cy="64"
            r={R}
            fill="none"
            strokeWidth="12"
            className="stroke-primary-container"
          />
          <circle
            cx="64"
            cy="64"
            r={R}
            fill="none"
            strokeWidth="12"
            strokeLinecap="round"
            className={`ring-progress ${ready ? "stroke-success" : "stroke-primary"}`}
            style={{
              strokeDasharray: C,
              ["--ring-offset" as string]: `${C * (1 - pct / 100)}`,
            }}
          />
        </svg>
        <div className="-mt-[104px] mb-12 flex h-14 flex-col items-center justify-center">
          {ready ? (
            <span className="anim-heartbeat text-success">
              <Icon name="favorite" size={36} />
            </span>
          ) : (
            <>
              <span className="text-headline-m font-medium tabular-nums text-on-surface">
                <AnimatedNumber value={left} />
              </span>
              <span className="text-label-m text-on-surface-variant">
                {bn ? "দিন বাকি" : "days left"}
              </span>
            </>
          )}
        </div>
        <p className="text-title-l text-on-surface">
          {ready
            ? bn
              ? "এখন রক্ত দিতে পারবেন"
              : "Ready to donate"
            : bn
              ? "বিশ্রামে আছেন"
              : "Resting"}
        </p>
        <p className="mt-1 text-body-m text-on-surface-variant">
          {ready
            ? bn
              ? `শেষবারের পর ${cooldown} দিন পার হয়েছে।`
              : `It's been ${cooldown}+ days since your last donation.`
            : bn
              ? `${profile.next_eligible_date} থেকে আবার দিতে পারবেন।`
              : `You can give again from ${profile.next_eligible_date}.`}
        </p>
      </Card>

      <div className="grid grid-cols-3 gap-3 lg:col-span-2">
        {[
          {
            icon: "bell" as const,
            n: profile.contacted_count,
            label: bn ? "বার জানানো হয়েছে" : "times asked",
          },
          {
            icon: "favorite" as const,
            n: profile.accepted_count,
            label: bn ? "বার রাজি হয়েছেন" : "times said yes",
          },
          {
            icon: "history" as const,
            n: rate ?? 0,
            label: bn ? "% সাড়া" : "% response",
            none: rate === null,
          },
        ].map((s) => (
          <Card
            key={s.label}
            variant="filled"
            className="lift bg-surface-container-low p-4 text-center sm:p-5"
          >
            <span className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-secondary-container text-on-secondary-container">
              <Icon name={s.icon} size={20} />
            </span>
            <p className="mt-2 text-headline-s font-medium tabular-nums text-on-surface">
              {s.none ? "–" : <AnimatedNumber value={s.n} />}
            </p>
            <p className="text-body-s text-on-surface-variant">{s.label}</p>
          </Card>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 lg:col-span-2">
        <Button icon="inbox" href="/donor/inbox">
          {bn ? "আমার ইনবক্স" : "Open my inbox"}
        </Button>
        <Button
          variant="outlined"
          icon="forum"
          onClick={() => window.dispatchEvent(new Event("rd:open-chat"))}
        >
          {bn ? "সহকারীর সাথে কথা বলুন" : "Ask the assistant"}
        </Button>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <RequireAuth>
      <DonorPage />
    </RequireAuth>
  );
}
