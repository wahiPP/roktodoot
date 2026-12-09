"use client";

import { useEffect } from "react";
import { applySettings, loadSettings } from "@/lib/settings";

/** Follows the phone's light/dark switch live when the mode is "System". */
export function SettingsSync() {
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      const s = loadSettings();
      if (s.mode === "system") applySettings(s);
    };
    mq.addEventListener("change", onChange);
    applySettings(loadSettings());
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return null;
}
