import type { APIRoute } from "astro";
import { GET_STRICT } from "../health";

/**
 * Monitor probe for external watchers: the same body as /api/health, but 503
 * when degraded so a stale scheduler heartbeat cannot hide behind an HTTP 200.
 * The public /api/health stays 200 by design — Fly removes an instance that
 * returns 503 from rotation, and the scheduler polls through that URL.
 */
export const GET: APIRoute = GET_STRICT;
