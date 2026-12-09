/** Blood group shown as an M3 tonal container, sized like an avatar. */

const SIZE = {
  sm: "h-8 min-w-8 px-1.5 text-title-s rounded-sm",
  md: "h-12 min-w-12 px-2 text-title-l rounded-md",
  lg: "h-14 min-w-14 px-2.5 text-headline-s rounded-lg",
  xl: "h-20 min-w-20 px-3 text-headline-l rounded-lg",
};

export function splitGroup(group: string): { abo: string; rh: string } {
  const m = /^(AB|A|B|O)([+-])$/.exec(group);
  return m ? { abo: m[1], rh: m[2] } : { abo: "", rh: "" };
}

export function BloodTag({ group, size = "md" }: { group: string | null; size?: keyof typeof SIZE }) {
  if (!group) {
    return (
      <span className={`inline-grid shrink-0 place-items-center bg-surface-container-highest font-medium text-on-surface-variant ${SIZE[size]}`}>
        ?
      </span>
    );
  }
  const { abo, rh } = splitGroup(group);
  return (
    <span
      className={`relative inline-grid shrink-0 place-items-center overflow-hidden bg-gradient-to-br from-primary-container to-primary/20 font-medium text-on-primary-container shadow-[inset_0_1px_0_rgb(255_255_255/0.35)] ${SIZE[size]}`}
      aria-label={`Blood group ${abo} ${rh === "+" ? "positive" : "negative"}`}
      data-abo={abo}
    >
      <span aria-hidden className="absolute -bottom-3 -right-2 h-8 w-8 rounded-full bg-primary/10" />
      <span aria-hidden="true" className="relative">
        {abo}
        {rh === "+" ? "+" : "−"}
      </span>
    </span>
  );
}
