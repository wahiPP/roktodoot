"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { Button, Card, PageTitle, Snackbar, Switch, TextField } from "@/components/md";
import { GroupPicker } from "@/components/ParsedDetailsForm";
import { useAuth, useLang } from "@/components/Providers";
import { RequireAuth } from "@/components/RequireAuth";
import { api, ApiError } from "@/lib/api";
import type { DonorProfile } from "@/lib/types";

const LocationPicker = dynamic(() => import("@/components/LocationPicker"), {
  ssr: false,
  loading: () => <div className="skeleton h-72 w-full rounded-none sm:h-96 lg:h-[calc(100dvh-220px)] lg:min-h-[420px]" />,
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
  const [areaState, setAreaState] = useState<"idle" | "loading" | "filled" | "failed">("idle");
  const [areaFlash, setAreaFlash] = useState(0);
  const [focus, setFocus] = useState(0);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoMsg, setGeoMsg] = useState("");
  const lookupId = useRef(0);

  const lookupArea = useCallback(
    async (lat: number, lng: number) => {
      const id = ++lookupId.current;
      setAreaState("loading");
      try {
        const r = await api<{ area: string }>(`/geo/reverse?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&lang=${lang}`);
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

  const locate = useCallback(
    (auto: boolean) => {
      if (!("geolocation" in navigator)) {
        if (!auto) setGeoMsg("This browser cannot share your location. Tap the map instead.");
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
          const perm = await navigator.permissions?.query({ name: "geolocation" as PermissionName });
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
    if (!pos) return setError("Tap the map to mark roughly where you live or work.");
    try {
      const p = await api<DonorProfile>("/donors", {
        method: "POST",
        body: { blood_group: group, lat: pos.lat, lng: pos.lng, area, phone, last_donation_date: last || null, consent, available: profile?.available ?? true },
      });
      setProfile(p);
      setMsg("Profile saved. You'll only be asked for nearby requests that match your group.");
      refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save");
    }
  }

  async function toggle(v: boolean) {
    if (!profile) return;
    setProfile(await api<DonorProfile>("/donors/me/availability", { method: "PATCH", body: { available: v } }));
    setMsg(v ? "You're available again." : "Paused. You won't be contacted until you turn this back on.");
  }

  async function remove() {
    if (!window.confirm("Delete your donor profile and phone number? You will not be contacted again.")) return;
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

  return (
    <div className="mx-auto w-full max-w-7xl px-4 pb-8 pt-4 md:px-8 md:pt-8">
      <PageTitle supporting={profile ? undefined : "Families never see your name or exact location. Your number is shared only after you say yes."}>
        {profile ? t("profile") : t("beDonor")}
      </PageTitle>

      {profile && (
        <Card variant="filled" className="anim-scale mb-6 flex items-center gap-4 bg-surface-container-low p-4 shadow-elev-1 sm:p-5">
          <span
            className={`grid h-12 w-12 place-items-center rounded-full transition-colors duration-300 ${
              profile.available ? "bg-success-container text-on-success-container" : "bg-surface-container-highest text-on-surface-variant"
            }`}
          >
            <Icon name={profile.available ? "play" : "pause"} size={22} />
          </span>
          <div className="flex-1">
            <p className="text-title-m text-on-surface">{profile.available ? t("available") : t("paused")}</p>
            <p className="text-body-m text-on-surface-variant">
              Asked {profile.contacted_count} times, said yes {profile.accepted_count} times
            </p>
          </div>
          <Switch checked={profile.available} onChange={toggle} label={t("available")} />
        </Card>
      )}

      {user?.phone && !user.phone_verified && (
        <Card variant="filled" className="anim-scale mb-6 bg-tertiary-container p-4 text-on-tertiary-container">
          <p className="flex items-center gap-2 text-title-s">
            <Icon name="verified" size={20} />
            Verify {user.phone}
          </p>
          <p className="mt-1 text-body-m">Verified donors are trusted more by families. Demo code: 123456</p>
          <div className="mt-3 flex items-start gap-2">
            <TextField label="Code" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} labelBg="bg-tertiary-container" className="w-40" />
            <Button className="mt-2" onClick={verify}>
              Verify
            </Button>
          </div>
        </Card>
      )}

      <form onSubmit={save} className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-8">
        <div className="stagger order-2 space-y-6 lg:order-1">
          <fieldset>
            <legend className="text-title-s text-on-surface">{t("bloodGroup")}</legend>
            <GroupPicker name="g" value={group} onChange={setGroup} />
          </fieldset>

          <div key={areaFlash} className={areaFlash ? "flash-fill rounded-[4px]" : undefined}>
            <TextField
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
          <TextField label="Phone" type="tel" leadingIcon="call" required value={phone} onChange={(e) => setPhone(e.target.value)} supporting="01XXXXXXXXX" />
          <TextField label="Last time you gave blood" type="date" value={last} onChange={(e) => setLast(e.target.value)} supporting="Leave empty if you never have" />

          <label className="flex cursor-pointer items-start gap-3 rounded-md bg-surface-container-low p-4 text-body-m text-on-surface transition-colors hover:bg-surface-container">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-primary" />
            I agree to be contacted for urgent blood requests near me. My phone number is shared with a family only after I say yes.
          </label>

          {error && (
            <p role="alert" className="text-body-m text-error">
              {error}
            </p>
          )}
          <Button type="submit" size="lg" icon="check" full>
            {t("save")}
          </Button>
        </div>

        <div className="anim-enter order-1 lg:order-2">
          <div className="lg:sticky lg:top-24">
            <p className="flex items-center gap-2 text-title-s text-on-surface">
              <Icon name="location" size={20} className="text-primary" />
              Where are you usually?
            </p>
            <p className="mb-3 text-body-m text-on-surface-variant">Tap the map. Families only ever see this rounded to about 1 km.</p>
            <div className="relative overflow-hidden rounded-xl border border-outline-variant shadow-elev-1">
              <LocationPicker
                className="h-72 sm:h-96 lg:h-[calc(100dvh-220px)] lg:min-h-[420px]"
                lat={pos?.lat ?? null}
                lng={pos?.lng ?? null}
                focus={focus}
                accuracy={accuracy}
                onPick={(lat, lng) => pick(lat, lng)}
              />
              <button
                type="button"
                onClick={() => locate(false)}
                disabled={locating}
                className="state-layer press absolute bottom-8 right-3 z-[500] inline-flex h-12 items-center gap-2 rounded-lg bg-surface-container-lowest px-4 text-label-l text-primary shadow-elev-2 disabled:opacity-70"
              >
                <Icon name="my_location" size={20} className={locating ? "spin-slow" : ""} />
                {locating ? "Finding you…" : "Use my location"}
              </button>
            </div>
            {geoMsg ? (
              <p role="status" className="anim-fade mt-2 flex items-center gap-1.5 text-body-s text-error">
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

      {profile && (
        <Button variant="text" icon="delete" className="mt-6 !text-error" onClick={remove}>
          {t("deleteData")}
        </Button>
      )}
      <Snackbar message={msg} onClose={() => setMsg("")} />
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
