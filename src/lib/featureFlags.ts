export const FEATURE_FLAG_NAMES = ["playerHome", "multiGroupJourney"] as const;

export type FeatureFlag = (typeof FEATURE_FLAG_NAMES)[number];

export interface FeatureFlagInfo {
  name: FeatureFlag;
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface LabFeatureFlagInfo {
  name: FeatureFlag;
  enabled: boolean;
  userEnabled: boolean;
  globalEnabled: boolean;
}

export function isFeatureFlagName(value: unknown): value is FeatureFlag {
  return typeof value === "string" && (FEATURE_FLAG_NAMES as readonly string[]).includes(value);
}

export function resolveFeatureFlags(rows: { name: string; enabled: boolean }[]): Record<FeatureFlag, boolean> {
  const flags = Object.fromEntries(FEATURE_FLAG_NAMES.map((name) => [name, false])) as Record<FeatureFlag, boolean>;
  for (const row of rows) {
    if (isFeatureFlagName(row.name)) flags[row.name] = row.enabled;
  }
  return flags;
}
