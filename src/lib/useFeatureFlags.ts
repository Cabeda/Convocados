import { useEffect, useState } from "react";
import { FEATURE_FLAG_NAMES, type FeatureFlag } from "./featureFlags";

const DEFAULT_FLAGS = Object.fromEntries(FEATURE_FLAG_NAMES.map((name) => [name, false])) as Record<FeatureFlag, boolean>;

export function useFeatureFlagsState(): { flags: Record<FeatureFlag, boolean>; loaded: boolean } {
  const [flags, setFlags] = useState<Record<FeatureFlag, boolean>>(DEFAULT_FLAGS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    fetch("/api/feature-flags", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { flags?: Partial<Record<FeatureFlag, boolean>> } | null) => {
        if (cancelled || !payload?.flags) return;
        setFlags((previous) => {
          const next = { ...previous };
          for (const name of FEATURE_FLAG_NAMES) {
            if (typeof payload.flags?.[name] === "boolean") next[name] = payload.flags[name] as boolean;
          }
          return next;
        });
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  return { flags, loaded };
}

export function useFeatureFlags(): Record<FeatureFlag, boolean> {
  return useFeatureFlagsState().flags;
}
