import { prisma } from "./db.server";
import { FEATURE_FLAG_NAMES, resolveFeatureFlags, type FeatureFlag, type FeatureFlagInfo } from "./featureFlags";

export async function getFeatureFlags(): Promise<Record<FeatureFlag, boolean>> {
  const rows = await prisma.featureFlag.findMany({ select: { name: true, enabled: true } });
  return resolveFeatureFlags(rows);
}

export async function listFeatureFlags(): Promise<FeatureFlagInfo[]> {
  const rows = await prisma.featureFlag.findMany();
  const byName = new Map(rows.map((row) => [row.name, row]));
  return FEATURE_FLAG_NAMES.map((name) => {
    const row = byName.get(name);
    return {
      name,
      enabled: row?.enabled ?? false,
      updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
    };
  });
}

export async function setFeatureFlag(name: FeatureFlag, enabled: boolean, updatedBy: string | null): Promise<FeatureFlagInfo> {
  const row = await prisma.featureFlag.upsert({
    where: { name },
    create: { name, enabled, updatedBy },
    update: { enabled, updatedBy },
  });
  return {
    name,
    enabled: row.enabled,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
  };
}
