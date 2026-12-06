import { execFileSync } from "node:child_process";

export interface CheckRunEvidence {
  __typename: "CheckRun"; name?: string; conclusion?: string | null; status?: string;
  startedAt?: string | null; completedAt?: string | null; detailsUrl?: string;
  checkSuite?: { app?: { id: string; slug: string } | null; workflowRun?: {
    id: string; createdAt: string; workflow: { id: string; name: string };
  } | null } | null;
}
interface StatusEvidence {
  __typename: "StatusContext"; context?: string; state?: string; createdAt?: string;
  creator?: { login: string } | null; targetUrl?: string | null;
}
type Evidence = CheckRunEvidence | StatusEvidence;
const bad = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const time = (value?: string | null) => Date.parse(value ?? "");
/** Never compare only display names: different publishers/workflows are independent. */
function identity(c: Evidence): string | null {
  if (c.__typename === "StatusContext") return c.creator?.login && c.context ? JSON.stringify([c.__typename, c.creator.login, c.context]) : null;
  const app = c.checkSuite?.app, workflow = c.checkSuite?.workflowRun?.workflow;
  if (!app?.id || !c.name || (app.slug === "github-actions" && !workflow?.id)) return null;
  return JSON.stringify([c.__typename, app.id, workflow?.id ?? "external", c.name]);
}
function newer(a: Evidence, b: Evidence): boolean {
  if (a.__typename !== b.__typename) return false;
  if (a.__typename === "StatusContext" && b.__typename === "StatusContext") return time(a.createdAt) > time(b.createdAt);
  if (a.__typename !== "CheckRun" || b.__typename !== "CheckRun") return false;
  const ar = a.checkSuite?.workflowRun, br = b.checkSuite?.workflowRun;
  if (ar || br) {
    if (!ar?.id || !br?.id) return false;
    if (ar.id !== br.id) return time(ar.createdAt) > time(br.createdAt);
  }
  // Within a workflow rerun (or an external publisher), missing/equal starts
  // are ambiguous. A late completion alone must never erase a failure.
  return time(a.startedAt) > time(b.startedAt);
}
export function currentFailures(checks: Evidence[]): string[] {
  return checks.filter(c => {
    const state = c.__typename === "CheckRun" ? c.conclusion : c.state;
    if (!bad.has((state ?? "").toUpperCase())) return false;
    const key = identity(c);
    return !key || !checks.some(other => identity(other) === key && newer(other, c));
  }).map(c => {
    const label = c.__typename === "CheckRun" ? `${c.name} [${c.checkSuite?.app?.slug ?? "unknown publisher"}/${c.checkSuite?.workflowRun?.workflow.name ?? "external"}]` : `${c.context} [${c.creator?.login ?? "unknown publisher"}]`;
    return `${label}: ${c.__typename === "CheckRun" ? c.conclusion : c.state} ${c.__typename === "CheckRun" ? c.detailsUrl ?? "" : c.targetUrl ?? ""}`.trim();
  });
}

const query = `query($owner:String!,$name:String!,$oid:GitObjectID!,$endCursor:String) {
  repository(owner:$owner,name:$name) { object(oid:$oid) { ... on Commit { oid statusCheckRollup {
    contexts(first:100,after:$endCursor) { pageInfo { hasNextPage endCursor } nodes { __typename
      ... on CheckRun { name conclusion status startedAt completedAt detailsUrl
        checkSuite { app { id slug } workflowRun { id createdAt workflow { id name } } } }
      ... on StatusContext { context state createdAt creator { login } targetUrl }
    } }
  } } } }
}`;
interface Page { errors?: unknown; data?: { repository?: { object?: { oid: string; statusCheckRollup: {
  contexts: { nodes: Evidence[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
} | null } | null } | null } }
/** Read the captured commit, paginating instead of treating a truncated rollup as green. */
export function loadCheckEvidence(repo: string, head: string, run: (args: string[]) => Page = args => JSON.parse(execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))): Evidence[] {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[a-f\d]{40}$/i.test(head)) throw new Error("Invalid check evidence target");
  const [owner, name] = repo.split("/"), checks: Evidence[] = [], seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const args = ["api", "graphql", "-f", `query=${query}`, "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `oid=${head}`];
    if (cursor) args.push("-F", `endCursor=${cursor}`);
    const page = run(args), commit = page.data?.repository?.object;
    if (page.errors || commit?.oid !== head) throw new Error("Cannot read captured-head check evidence");
    if (!commit.statusCheckRollup) break; // No checks yet; never itself a repair reason.
    const connection = commit.statusCheckRollup.contexts;
    if (!connection?.nodes || !connection.pageInfo) throw new Error("Incomplete check evidence");
    checks.push(...connection.nodes);
    cursor = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    if (connection.pageInfo.hasNextPage && (!cursor || seen.has(cursor) || seen.size >= 20)) throw new Error("Incomplete check evidence pagination");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return checks;
}
