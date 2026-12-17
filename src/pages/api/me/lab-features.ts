import type { APIRoute } from "astro";
import { getSession } from "~/lib/auth.helpers.server";
import { isFeatureFlagName } from "~/lib/featureFlags";
import { listLabFeatureFlags, setUserLabFeature } from "~/lib/featureFlags.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";

export const GET: APIRoute = async ({ request }) => {
  const session = await getSession(request);
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json(
    { flags: await listLabFeatureFlags(session.user.id) },
    { headers: { "Cache-Control": "no-store" } },
  );
};

export const PUT: APIRoute = async ({ request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const session = await getSession(request);
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { name, enabled } = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (!isFeatureFlagName(name)) {
    return Response.json({ error: "Unknown feature flag" }, { status: 400 });
  }
  if (typeof enabled !== "boolean") {
    return Response.json({ error: "enabled must be a boolean" }, { status: 400 });
  }

  return Response.json({ flag: await setUserLabFeature(session.user.id, name, enabled) });
};
