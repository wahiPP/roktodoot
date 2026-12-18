import { formatCountdown, fromDhakaInput, isSearching, statusTone, toDhakaInput } from "@/lib/format";

describe("formatCountdown", () => {
  it("formats minutes and seconds", () => {
    expect(formatCountdown(605)).toBe("10:05");
    expect(formatCountdown(0)).toBe("00:00");
  });
  it("shows dashes when there is no deadline", () => {
    expect(formatCountdown(null)).toBe("--:--");
  });
});

describe("Dhaka time inputs", () => {
  it("round-trips through datetime-local in Dhaka time", () => {
    const iso = "2026-11-01T16:00:00.000Z"; // 22:00 in Dhaka
    expect(toDhakaInput(iso)).toBe("2026-11-01T22:00");
    expect(fromDhakaInput("2026-11-01T22:00")).toBe(iso);
  });
  it("handles empty values", () => {
    expect(toDhakaInput(null)).toBe("");
    expect(fromDhakaInput("")).toBeNull();
  });
});

describe("status helpers", () => {
  it("groups statuses into tones", () => {
    expect(statusTone("WAVE_2")).toBe("rokto");
    expect(statusTone("ACCEPTED")).toBe("ok");
    expect(statusTone("HELD")).toBe("wait");
    expect(statusTone("EXPIRED")).toBe("muted");
  });
  it("knows when the search is running", () => {
    expect(isSearching("WAVE_1")).toBe(true);
    expect(isSearching("BANK_FALLBACK")).toBe(true);
    expect(isSearching("FULFILLED")).toBe(false);
  });
});
