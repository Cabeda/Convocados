import type { APIRoute } from "astro";
import { getSession } from "~/lib/auth.helpers.server";
import { getViewerMoneyOverview } from "~/lib/moneyOverview.server";

export const GET: APIRoute = async ({ request }) => {
  const session = await getSession(request);
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json(
    await getViewerMoneyOverview(session.user.id),
    { headers: { "Cache-Control": "no-store" } },
  );
};
