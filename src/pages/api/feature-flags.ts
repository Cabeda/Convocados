import type { APIRoute } from "astro";
import { getFeatureFlags } from "~/lib/featureFlags.server";

export const GET: APIRoute = async () => Response.json(
  { flags: await getFeatureFlags() },
  { headers: { "Cache-Control": "no-store" } },
);
