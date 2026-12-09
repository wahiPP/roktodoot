"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BloodTag } from "@/components/BloodTag";
import { Icon } from "@/components/Icon";
import { Button, Card, Fab, PageTitle } from "@/components/md";
import { useLang } from "@/components/Providers";
import { RequireAuth } from "@/components/RequireAuth";
import { StatusBadge } from "@/components/StatusBadge";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { BloodRequest } from "@/lib/types";

function MyRequests() {
  const { t, lang } = useLang();
  const [items, setItems] = useState<BloodRequest[] | null>(null);

  useEffect(() => {
    api<BloodRequest[]>("/requests/mine").then(setItems).catch(() => setItems([]));
  }, []);

  return (
    <div className="mx-auto w-full max-w-7xl px-5 pb-12 pt-6 sm:px-8 md:px-12 md:pt-10">
      <div className="flex items-start justify-between gap-4">
        <PageTitle>{t("myRequests")}</PageTitle>
        <Button icon="bloodtype" href="/" className="hidden md:inline-flex">
          {lang === "bn" ? "নতুন অনুরোধ" : "New request"}
        </Button>
      </div>
      {items === null ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-36 rounded-md" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Card variant="outlined" className="anim-scale mx-auto flex max-w-xl flex-col items-center p-10 text-center">
          <span className="anim-float grid h-16 w-16 place-items-center rounded-full bg-secondary-container text-on-secondary-container">
            <Icon name="bloodtype" size={32} />
          </span>
          <p className="mt-4 text-title-m text-on-surface">You have not asked for blood yet</p>
          <p className="mt-1 text-body-m text-on-surface-variant">Describe the need and we contact donors near the hospital.</p>
          <Button className="mt-4" icon="search" href="/">
            Start a request
          </Button>
        </Card>
      ) : (
        <div className="stagger grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((r) => (
            <Link
              key={r.id}
              href={r.status === "PARSED" ? `/request/new?id=${r.id}` : `/requests/${r.id}`}
              className="state-layer lift group flex flex-col gap-4 rounded-md border border-outline-variant bg-surface-container-low p-5 transition-colors hover:border-primary/40"
            >
              <div className="flex items-start gap-4">
                <BloodTag group={r.blood_group} size="lg" />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-title-m text-on-surface">{r.hospital_name ?? "Hospital not set"}</p>
                  <p className="mt-0.5 flex items-center gap-1 text-body-m text-on-surface-variant">
                    <Icon name="schedule" size={16} />
                    {formatDateTime(r.created_at, lang)}
                  </p>
                </div>
                <Icon name="arrow_back" size={20} className="rotate-180 text-on-surface-variant transition-transform duration-300 group-hover:translate-x-1" />
              </div>
              <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                <StatusBadge status={r.status} lang={lang} />
                <span className="text-label-m text-on-surface-variant">
                  {r.units ?? "?"} {r.units === 1 ? t("bag") : t("bagsLower")}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
      <div className="md:hidden">
        <Fab icon="bloodtype" label={lang === "bn" ? "নতুন অনুরোধ" : "New request"} href="/" />
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <RequireAuth>
      <MyRequests />
    </RequireAuth>
  );
}
