import type { APIRoute } from "astro";
import { featureFlags } from "../../lib/featureFlags";

export const GET: APIRoute = () => Response.json(
  { flags: featureFlags() },
  { headers: { "Cache-Control": "no-store" } },
);
