import type { APIRoute } from "astro";
import { getSession } from "~/lib/auth.helpers.server";
import { isAdmin } from "~/lib/admin.server";
import { isFeatureFlagName } from "~/lib/featureFlags";
import { listFeatureFlags, setFeatureFlag } from "~/lib/featureFlags.server";
import { rateLimitResponse } from "~/lib/apiRateLimit.server";

async function requireAdmin(request: Request): Promise<Response | null> {
  const session = await getSession(request);
  if (!session?.user?.id || !(await isAdmin(session.user.id))) {
    return new Response("Forbidden", { status: 403 });
  }
  return null;
}

export const GET: APIRoute = async ({ request }) => {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  return Response.json(
    { flags: await listFeatureFlags() },
    { headers: { "Cache-Control": "no-store" } },
  );
};

export const PUT: APIRoute = async ({ request }) => {
  const limited = await rateLimitResponse(request, "write");
  if (limited) return limited;

  const session = await getSession(request);
  if (!session?.user?.id || !(await isAdmin(session.user.id))) {
    return new Response("Forbidden", { status: 403 });
  }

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

  const flag = await setFeatureFlag(name, enabled, session.user.id);
  return Response.json({ flag });
};
