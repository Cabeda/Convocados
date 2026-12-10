import type { APIRoute } from "astro";
import { requireCronSecret } from "~/lib/cronAuth.server";
import { runSeasonCadenceSweep } from "~/lib/seasonCadence.server";

/**
 * Season calendar sweep (ADR 0059): for every event that picked a cadence,
 * create the Seasons it is missing and warn its owner and admins when one is
 * about to open, so the crews are set up before the first game.
 *
 * Driven hourly by the scheduler worker. Idempotent: a pass with nothing due
 * creates and sends nothing.
 */
export const POST: APIRoute = async ({ request }) => {
  const cronSecret = import.meta.env.CRON_SECRET ?? process.env.CRON_SECRET;
  const denied = requireCronSecret(request, cronSecret);
  if (denied) return denied;

  return Response.json({ ok: true, ...(await runSeasonCadenceSweep()) });
};
