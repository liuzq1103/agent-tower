import { Platform } from "react-native";

export function watchReducedMotion(update: (reduced: boolean) => void) {
  if (Platform.OS !== "web") return;
  const browser = globalThis as typeof globalThis & {
    matchMedia?(query: string): {
      matches: boolean;
      addEventListener?(type: "change", listener: () => void): void;
      removeEventListener?(type: "change", listener: () => void): void;
    };
  };
  const media = browser.matchMedia?.("(prefers-reduced-motion: reduce)");
  const refresh = () => update(media?.matches ?? false);
  refresh();
  media?.addEventListener?.("change", refresh);
  return () => media?.removeEventListener?.("change", refresh);
}
