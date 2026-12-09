import type { Lang } from "@/lib/i18n";
import type { RequestStatus } from "@/lib/types";
import { Icon } from "./Icon";

const STEPS: Record<Lang, string[]> = {
  en: ["5 km", "10 km", "25 km", "Banks"],
  bn: ["৫ কিমি", "১০ কিমি", "২৫ কিমি", "ব্যাংক"],
};

/** Which ring the search has reached, as a horizontal stepper. */
export function WaveStepper({ status, currentWave, lang = "en" }: { status: RequestStatus; currentWave: number; lang?: Lang }) {
  const searching = status.startsWith("WAVE") || status === "BANK_FALLBACK";
  const reached = status === "BANK_FALLBACK" ? 4 : currentWave;
  const steps = STEPS[lang];
  return (
    <ol className="flex items-center" aria-label="Search progress">
      {steps.map((label, i) => {
        const step = i + 1;
        const active = searching && step === reached;
        const done = step < reached || (!searching && step <= reached);
        return (
          <li key={label} className="flex flex-1 items-center last:flex-none" aria-current={active ? "step" : undefined}>
            <span className="flex flex-col items-center gap-1">
              <span
                className={`grid h-7 w-7 place-items-center rounded-full text-label-s transition-all duration-500 ease-emphasized ${
                  active ? "halo scale-110 bg-primary text-on-primary ring-4 ring-primary/20 [--halo:rgb(var(--md-primary))]" : done ? "bg-on-surface-variant text-surface" : "border border-outline text-on-surface-variant"
                }`}
              >
                {done ? <Icon name="check" size={14} /> : step}
              </span>
              <span className={`whitespace-nowrap text-label-m ${active ? "text-primary" : "text-on-surface-variant"}`}>{label}</span>
            </span>
            {step < steps.length && (
              <span className="relative mx-1 mb-5 h-0.5 flex-1 overflow-hidden rounded-full bg-outline-variant">
                <span className={`absolute inset-0 origin-left bg-on-surface-variant transition-transform duration-700 ease-emphasized ${done ? "scale-x-100" : "scale-x-0"}`} />
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
