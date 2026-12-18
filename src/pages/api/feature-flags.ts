import type { APIRoute } from "astro";
import { getSession } from "~/lib/auth.helpers.server";
import { getFeatureFlags } from "~/lib/featureFlags.server";

export const GET: APIRoute = async ({ request }) => {
  let userId: string | null = null;
  if (request?.headers.get("cookie") || request?.headers.get("authorization")) {
    const session = await getSession(request).catch(() => null);
    userId = session?.user?.id ?? null;
  }
  return Response.json(
    { flags: await getFeatureFlags(userId) },
    { headers: { "Cache-Control": "no-store" } },
  );
};
