/** Reporting only: a category never grants a retry, clears a hold or changes merge authority. */
export type BlockKind = "technical" | "decision" | "unknown";

export function ownerQuestion(raw: string | null | undefined): { question: string; recommendation: string } | null {
  try {
    if (!raw || raw.length > 5000) return null;
    const data = JSON.parse(raw);
    if (!data || [data.question, data.recommendation].some(value => typeof value !== "string" || !value.trim() || value.length > 2000)) return null;
    return { question: data.question.trim(), recommendation: data.recommendation.trim() };
  } catch { return null; }
}

export function blockKind(status: string | null | undefined, outcome: string | null | undefined, question?: string | null): BlockKind {
  if (outcome?.trim() !== "success" || status?.trim() !== "blocked") return "technical";
  return ownerQuestion(question) ? "decision" : "unknown";
}

export function blockNotice(kind: BlockKind, owner: string, rawQuestion?: string | null, facts?: string): string {
  const marker = `<!-- factory:block:${kind} -->`;
  const context = facts?.trim() ? `\n\nState when this hold was posted: ${facts.trim()}` : "";
  if (kind === "decision") {
    const question = ownerQuestion(rawQuestion);
    return `${marker}\n@${owner} the handoff requests owner input. Review its concrete choice and recommendation, record your answer, then comment /factory resume.${question ? `\n\n**Question:** ${question.question}\n\n**Recommendation:** ${question.recommendation}` : ""}${context}`;
  }
  if (kind === "technical") return `${marker}\n**Technical recovery required.** Inspect the linked run and retained work, fix the execution or validation failure, and revalidate within the existing budget. A technical failure does not establish a missing owner decision. An exhausted budget still requires an authenticated owner resume; this report grants no additional attempts.${context}`;
  return `${marker}\n@${owner} this hold has not been classified. Inspect its evidence: technical failures need diagnosis and recovery; an owner decision must state a concrete choice and recommendation. The label alone does not establish a missing decision. Existing hold, budget and owner-resume rules still apply.${context}`;
}

/**
 * An unrelated blocker parks the Change instead of escalating it: the factory
 * files (or reuses) an Issue for the blocker, posts this marker, and holds the
 * Change under `factory:blocked`. The picker skips held Changes, and the
 * decisions sweep auto-resumes the Change when the blocker Issue closes.
 */
export function blockedByMarker(issue: number): string {
  return `<!-- factory:blocked-by:#${issue} -->`;
}

/** The most recent blocker Issue a thread names, or null when it was never parked. */
export function latestBlockedBy(bodies: Array<string | null | undefined>): number | null {
  let found: number | null = null;
  for (const body of bodies) {
    for (const match of body?.matchAll(/<!-- factory:blocked-by:#(\d+) -->/g) ?? []) {
      found = Number(match[1]);
    }
  }
  return found;
}

interface Report { body: string; author: string; createdAt: string }
/** A report is posted immediately before applying its hold. Ignore unrelated generations. */
export function reportedBlockKind(reports: Report[], blockedAt: string, publishers: string[]): BlockKind {
  const since = Date.parse(blockedAt);
  if (!Number.isFinite(since)) return "unknown";
  const recent = reports.filter(report => publishers.includes(report.author) &&
    Date.parse(report.createdAt) >= since - 60_000 &&
    /^<!-- factory:block:(technical|decision|unknown) -->\r?\n/.test(report.body));
  recent.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return (recent.at(-1)?.body.match(/^<!-- factory:block:(technical|decision|unknown) -->/)?.[1] as BlockKind | undefined) ?? "unknown";
}
