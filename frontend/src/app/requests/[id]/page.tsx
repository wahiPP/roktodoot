"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BloodTag } from "@/components/BloodTag";
import { Icon } from "@/components/Icon";
import { DOT_LEGEND } from "@/components/legend";
import { AnimatedNumber, Button, Card, LinearProgress, ListItem } from "@/components/md";
import { useAuth, useLang } from "@/components/Providers";
import { RequireAuth } from "@/components/RequireAuth";
import { StatusBadge, UrgencyTag } from "@/components/StatusBadge";
import { Timeline } from "@/components/Timeline";
import { WaveStepper } from "@/components/WaveStepper";
import { api, ApiError } from "@/lib/api";
import { formatCountdown, formatDateTime, isSearching } from "@/lib/format";
import type { BloodRequest } from "@/lib/types";
import { useRequestMap } from "@/lib/useRequestMap";

const EscalationMap = dynamic(() => import("@/components/EscalationMap"), {
  ssr: false,
  loading: () => <div className="skeleton h-full w-full rounded-none" />,
});

const CONFETTI_COLORS = ["#B3261E", "#1E6B30", "#F2B8B5", "#FFB4AB", "#7D5260", "#FDD663"];

/** A one-off burst of confetti when a donor says yes. */
function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 26 }, (_, i) => {
        const angle = (i / 26) * Math.PI * 2;
        const dist = 90 + ((i * 37) % 80);
        return {
          x: `${Math.round(Math.cos(angle) * dist * 1.6)}px`,
          y: `${Math.round(Math.sin(angle) * dist - 30)}px`,
          r: `${(i * 67) % 540}deg`,
          color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
          delay: `${(i % 5) * 40}ms`,
        };
      }),
    [],
  );
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {pieces.map((p, i) => (
        <span
          key={i}
          className="confetti"
          style={{ background: p.color, animationDelay: p.delay, ["--x" as string]: p.x, ["--y" as string]: p.y, ["--r" as string]: p.r }}
        />
      ))}
    </span>
  );
}

function RequestPage() {
  const id = Number(useParams<{ id: string }>().id);
  const { user } = useAuth();
  const { t, lang } = useLang();
  const [req, setReq] = useState<BloodRequest | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const canSeeMap = !!req && (req.is_mine || user?.role === "admin");
  const { snap, live, secondsLeft } = useRequestMap(id, canSeeMap);

  // Longest countdown seen for this wave, so the progress bar can show how much is left.
  const waveTotal = useRef<{ wave: number; total: number }>({ wave: 0, total: 0 });
  if (snap && secondsLeft !== null) {
    if (waveTotal.current.wave !== snap.current_wave) waveTotal.current = { wave: snap.current_wave, total: secondsLeft };
    waveTotal.current.total = Math.max(waveTotal.current.total, secondsLeft);
  }

  const load = useCallback(() => {
    api<BloodRequest>(`/requests/${id}`)
      .then(setReq)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load"));
  }, [id]);

  useEffect(load, [load]);
  useEffect(() => {
    if (snap && req && snap.status !== req.status) load();
  }, [snap, req, load]);

  async function act(path: string) {
    setBusy(true);
    try {
      setReq(await api<BloodRequest>(`/requests/${id}/${path}`, { method: "POST" }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Action failed");
    }
    setBusy(false);
  }

  if (error && !req) return <p className="p-6 text-body-l text-error">{error}</p>;
  if (!req)
    return (
      <div className="lg:grid lg:h-[calc(100dvh-96px)] lg:grid-cols-[minmax(0,1fr)_440px]">
        <div className="skeleton h-[50vh] rounded-none lg:h-full" />
        <div className="space-y-4 p-6">
          <div className="skeleton h-40 rounded-md" />
          <div className="skeleton h-24 rounded-md" />
          <div className="skeleton h-64 rounded-md" />
        </div>
      </div>
    );

  const waveRunning = isSearching(req.status) && req.status !== "BANK_FALLBACK";
  const showMap = canSeeMap && !["PARSED", "HELD", "REJECTED"].includes(req.status);
  const showStepper = req.current_wave > 0 || req.status === "BANK_FALLBACK";
  const pctLeft = waveTotal.current.total && secondsLeft !== null ? (secondsLeft / waveTotal.current.total) * 100 : 0;
  const countdownLabel =
    req.current_wave < 3
      ? lang === "bn"
        ? `ধাপ ${req.current_wave + 1} শুরু হবে`
        : `Wave ${req.current_wave + 1} starts in`
      : lang === "bn"
        ? "ব্লাড ব্যাংক দেখানো হবে"
        : "Blood banks listed in";

  const counts = snap
    ? DOT_LEGEND.map((d) => ({ ...d, n: snap.donors.filter((x) => x.status === d.status).length }))
    : [];

  const panel = (
    <div className="stagger space-y-4">
      <Card variant="filled" className="overflow-hidden bg-surface-container-low p-5 shadow-elev-1">
        <div className="flex items-start gap-4">
          <BloodTag group={req.blood_group} size="xl" />
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <p className="text-headline-s text-on-surface">
                {req.units} {req.units === 1 ? t("bag") : t("bagsLower")}
              </p>
              <UrgencyTag urgency={req.urgency} label={t("critical")} />
            </div>
            <p className="mt-1 flex items-start gap-1.5 text-body-l text-on-surface">
              <Icon name="hospital" size={20} className="mt-0.5 shrink-0 text-primary" />
              {req.hospital_name}
            </p>
            {req.needed_by && (
              <p className="mt-0.5 flex items-center gap-1.5 text-body-m text-on-surface-variant">
                <Icon name="schedule" size={18} />
                {t("neededBy")} {formatDateTime(req.needed_by, lang)}
              </p>
            )}
          </div>
        </div>
        <div className="mt-4">
          <StatusBadge status={req.status} lang={lang} />
        </div>
        {showStepper && (
          <div className="mt-5">
            <WaveStepper status={req.status} currentWave={req.current_wave} lang={lang} />
          </div>
        )}
      </Card>

      {req.status === "HELD" && (
        <Card variant="filled" className="flex gap-3 bg-tertiary-container p-4 text-on-tertiary-container">
          <Icon name="shield" />
          <p className="text-body-m">{t("heldReview")}</p>
        </Card>
      )}

      {req.donor_contact && (
        <Card variant="filled" className="anim-scale relative overflow-hidden bg-success-container p-5 text-on-success-container">
          <Confetti />
          <span aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-success/10" />
          <span aria-hidden className="pointer-events-none absolute -right-2 top-10 h-20 w-20 rounded-full bg-success/10" />
          <div className="relative flex items-center gap-3">
            <span className="anim-heartbeat grid h-11 w-11 place-items-center rounded-full bg-success text-on-success">
              <Icon name="favorite" />
            </span>
            <p className="text-title-l">{t("donorFound")}</p>
          </div>
          <p className="relative mt-3 text-body-l">
            {req.donor_contact.name}, {req.donor_contact.blood_group}
          </p>
          {req.donor_contact.phone && (
            <a
              href={`tel:${req.donor_contact.phone}`}
              className="state-layer press relative mt-4 flex h-14 items-center justify-center gap-2 rounded-full bg-success text-title-m text-on-success shadow-elev-1"
            >
              <Icon name="call" />
              {t("callDonor")} {req.donor_contact.phone}
            </a>
          )}
        </Card>
      )}

      {req.requester_contact?.phone && (
        <Card variant="filled" className="anim-scale bg-success-container p-5 text-on-success-container">
          <p className="text-body-l">Thank you. Call the family to arrange the donation.</p>
          <a
            href={`tel:${req.requester_contact.phone}`}
            className="state-layer press mt-3 flex h-12 items-center justify-center gap-2 rounded-full bg-success text-label-l text-on-success"
          >
            <Icon name="call" size={20} />
            {req.requester_contact.phone}
          </a>
        </Card>
      )}

      {snap && snap.blood_banks.length > 0 && (
        <Card variant="outlined" className="anim-scale overflow-hidden">
          <h2 className="px-4 pt-4 text-title-m text-on-surface">{t("bloodBanks")}</h2>
          <div className="stagger divide-y divide-outline-variant">
            {snap.blood_banks.map((b) => (
              <ListItem
                key={b.id}
                leading={
                  <span className="grid h-10 w-10 place-items-center rounded-full bg-secondary-container text-on-secondary-container">
                    <Icon name="bank" size={20} />
                  </span>
                }
                headline={b.name}
                supporting={`${b.distance_km} km away`}
                trailing={
                  <a href={`tel:${b.phone}`} aria-label={`Call ${b.name}`} className="state-layer press grid h-10 w-10 place-items-center rounded-full bg-primary text-on-primary">
                    <Icon name="call" size={20} />
                  </a>
                }
              />
            ))}
          </div>
        </Card>
      )}

      {snap && snap.donors.length > 0 && (
        <div className={`grid grid-cols-4 gap-2 ${showMap ? "lg:hidden" : ""}`} aria-label="Donors contacted">
          {counts.map((d) => (
            <Card key={d.status} variant="outlined" className="px-2 py-3 text-center">
              <span className="block text-headline-s text-on-surface">
                <AnimatedNumber value={d.n} />
              </span>
              <span className="inline-flex items-center gap-1 text-label-s text-on-surface-variant">
                <span className="h-2 w-2 rounded-full" style={{ background: d.color }} />
                {d.label}
              </span>
            </Card>
          ))}
        </div>
      )}

      {snap && snap.timeline.length > 0 && (
        <Card variant="outlined" className="p-4">
          <h2 className="mb-4 text-title-m text-on-surface">{t("timeline")}</h2>
          <Timeline items={snap.timeline} lang={lang} />
        </Card>
      )}

      {req.is_mine && (req.status === "ACCEPTED" || !["FULFILLED", "CANCELLED", "EXPIRED", "REJECTED"].includes(req.status)) && (
        <div className="flex flex-wrap justify-end gap-2 pb-2">
          {!["FULFILLED", "CANCELLED", "EXPIRED", "REJECTED"].includes(req.status) && (
            <Button variant="outlined" icon="close" disabled={busy} onClick={() => act("cancel")}>
              {t("cancelRequest")}
            </Button>
          )}
          {req.status === "ACCEPTED" && (
            <Button variant="filled" icon="task" disabled={busy} onClick={() => act("fulfil")}>
              {t("donationDone")}
            </Button>
          )}
        </div>
      )}
      {error && <p className="text-body-m text-error">{error}</p>}
    </div>
  );

  if (!showMap) {
    return <div className="mx-auto w-full max-w-2xl px-5 py-8 sm:px-8 md:py-10">{panel}</div>;
  }

  return (
    <div className="lg:grid lg:h-[calc(100dvh-96px)] lg:grid-cols-[minmax(0,1fr)_440px] xl:grid-cols-[minmax(0,1fr)_480px]">
      <section
        className="anim-fade relative h-[62vh] min-h-[340px] overflow-hidden md:h-[68vh] lg:h-full"
        aria-label="Live escalation map"
      >
        {snap ? <EscalationMap snap={snap} /> : <div className="skeleton h-full w-full rounded-none" />}

        {waveRunning && (
          <Card
            variant="elevated"
            className="anim-scale pointer-events-none absolute right-3 top-3 z-[500] w-44 bg-surface-container-lowest/95 p-3 backdrop-blur md:w-56 md:p-4"
          >
            <p className="text-label-m text-on-surface-variant">{countdownLabel}</p>
            <p className="font-medium tabular-nums text-headline-s text-on-surface md:text-headline-m" aria-live="polite">
              <span key={secondsLeft ?? "x"} className="tick">
                {formatCountdown(secondsLeft)}
              </span>
            </p>
            <LinearProgress value={pctLeft} className="mt-2" />
          </Card>
        )}

        {snap && snap.donors.length > 0 && (
          <div
            className="anim-sheet absolute bottom-10 left-1/2 z-[500] hidden -translate-x-1/2 items-stretch gap-1 rounded-xl bg-surface-container-lowest/95 p-1.5 shadow-elev-2 backdrop-blur lg:flex"
            aria-label="Donors contacted"
          >
            {counts.map((d) => (
              <div key={d.status} className="flex min-w-[96px] flex-col items-center rounded-lg px-4 py-2">
                <span className="text-headline-s font-medium tabular-nums text-on-surface">
                  <AnimatedNumber value={d.n} />
                </span>
                <span className="inline-flex items-center gap-1.5 text-label-m text-on-surface-variant">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />
                  {d.label}
                </span>
              </div>
            ))}
          </div>
        )}

        <span className="absolute bottom-8 left-3 z-[500] inline-flex h-8 items-center gap-2 rounded-full bg-surface-container-lowest/95 px-3 text-label-m text-on-surface shadow-elev-1 backdrop-blur lg:bottom-10">
          <span className="relative flex h-2.5 w-2.5">
            {live && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" />}
            <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${live ? "bg-success" : "bg-tertiary"}`} />
          </span>
          {live ? "Live" : "Updating every few seconds"}
        </span>
      </section>

      <aside className="anim-sheet relative z-10 -mt-7 rounded-t-xl bg-surface px-5 pb-28 pt-3 shadow-[0_-4px_16px_rgb(0_0_0/0.12)] md:px-8 lg:mt-0 lg:overflow-y-auto lg:rounded-none lg:border-l lg:border-outline-variant/60 lg:pt-6 lg:shadow-none thin-scroll">
        <div className="mx-auto mb-3 h-1 w-8 rounded-full bg-on-surface-variant/40 lg:hidden" aria-hidden />
        <div className="mx-auto max-w-2xl">{panel}</div>
      </aside>
    </div>
  );
}

export default function Page() {
  return (
    <RequireAuth>
      <RequestPage />
    </RequireAuth>
  );
}
