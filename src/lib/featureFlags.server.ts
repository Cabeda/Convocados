import { prisma } from "./db.server";
import {
  FEATURE_FLAG_NAMES,
  resolveFeatureFlags,
  type FeatureFlag,
  type FeatureFlagInfo,
  type LabFeatureFlagInfo,
} from "./featureFlags";

export async function getFeatureFlags(userId?: string | null): Promise<Record<FeatureFlag, boolean>> {
  const [globalRows, userRows] = await Promise.all([
    prisma.featureFlag.findMany({ select: { name: true, enabled: true } }),
    userId
      ? prisma.userFeatureFlag.findMany({ where: { userId, enabled: true }, select: { name: true, enabled: true } })
      : Promise.resolve([]),
  ]);
  return resolveFeatureFlags([...globalRows, ...userRows]);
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

export async function listLabFeatureFlags(userId: string): Promise<LabFeatureFlagInfo[]> {
  const [globalRows, userRows] = await Promise.all([
    prisma.featureFlag.findMany({ select: { name: true, enabled: true } }),
    prisma.userFeatureFlag.findMany({ where: { userId }, select: { name: true, enabled: true } }),
  ]);
  const globalByName = new Map(globalRows.map((row) => [row.name, row.enabled]));
  const userByName = new Map(userRows.map((row) => [row.name, row.enabled]));
  return FEATURE_FLAG_NAMES.map((name) => {
    const globalEnabled = globalByName.get(name) ?? false;
    const userEnabled = userByName.get(name) ?? false;
    return { name, globalEnabled, userEnabled, enabled: globalEnabled || userEnabled };
  });
}

export async function setUserLabFeature(userId: string, name: FeatureFlag, enabled: boolean): Promise<LabFeatureFlagInfo> {
  const [row, global] = await Promise.all([
    prisma.userFeatureFlag.upsert({
      where: { userId_name: { userId, name } },
      create: { userId, name, enabled },
      update: { enabled },
    }),
    prisma.featureFlag.findUnique({ where: { name }, select: { enabled: true } }),
  ]);
  const globalEnabled = global?.enabled ?? false;
  return { name, globalEnabled, userEnabled: row.enabled, enabled: globalEnabled || row.enabled };
}
