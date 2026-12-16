export const FEATURE_FLAG_NAMES = ["playerHome"] as const;

export type FeatureFlag = (typeof FEATURE_FLAG_NAMES)[number];

const ENV_KEYS: Record<FeatureFlag, string> = {
  playerHome: "FEATURE_PLAYER_HOME",
};

function parseFlag(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(normalized)) return true;
  if (["0", "false", "off", "no"].includes(normalized)) return false;
  return undefined;
}

export function featureFlags(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): Record<FeatureFlag, boolean> {
  const flags = {} as Record<FeatureFlag, boolean>;
  for (const name of FEATURE_FLAG_NAMES) {
    flags[name] = parseFlag(env[ENV_KEYS[name]]) ?? false;
  }
  return flags;
}
