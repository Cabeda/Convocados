/**
 * The factory's ordered model chain (`runtime.modelChain` in factory.json):
 * provider/model strings in preference order. Provider-agnostic by
 * construction — an entry is whatever `/models` shows after connecting a
 * provider (OpenCode Go, a ChatGPT/Codex sign-in, Claude Agent, an API key…),
 * so moving the factory to another subscription is reordering this list (and
 * the FACTORY_MODEL repo variable, which must name the head: workflows pass
 * it as `--model`, and the plugin below only routes sessions already on a
 * chain model).
 *
 * Pure helpers, shared by the OpenCode plugin in
 * `.opencode/plugins/model-fallback.js` and unit-tested directly. The plugin
 * enforces the chain at runtime:
 *   - retry: on an availability failure the current model is marked down for
 *     a cooldown and the session is switched to the next healthy entry
 *     (any provider — `session.switchModel`);
 *   - resolve: per request, the first healthy entry on the *same* provider
 *     (the resolve hook cannot cross providers) — which also switches back
 *     to the head once its cooldown expires, when head and fallback share a
 *     provider. A cross-provider switch is one-way for the session; the
 *     next factory run starts again from FACTORY_MODEL.
 */

export function parseModelChain(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Configure factory runtime.modelChain as a non-empty provider/model list");
  }
  const chain = raw.map((entry) => {
    const slash = typeof entry === "string" ? entry.indexOf("/") : -1;
    const providerID = slash > 0 ? entry.slice(0, slash) : "";
    const id = slash > 0 ? entry.slice(slash + 1) : "";
    if (!providerID || !id) throw new Error(`Invalid factory modelChain entry: ${String(entry)} (want provider/model)`);
    return { providerID, id };
  });
  const keys = chain.map((entry) => `${entry.providerID}/${entry.id}`);
  if (new Set(keys).size !== keys.length) throw new Error("Configure factory runtime.modelChain without duplicated entries");
  return chain;
}

export function isUnavailableError(error) {
  const status = error?.status;
  if (status === 429 || status === 408 || status === 404) return true;
  if (typeof status === "number" && status >= 500) return true;
  return /unavailable|overloaded|overload|capacity|not found|timeout|timed.?out|network|fetch failed|ECONN|rate.?limit|quota/i.test(
    `${error?.type ?? ""} ${error?.message ?? ""}`,
  );
}

const keyOf = (model) => `${model.providerID}/${model.id}`;
const isHealthy = (downUntil, entry, now) => (downUntil.get(keyOf(entry)) ?? 0) <= now;

/** First healthy entry on the current model's provider (resolve-hook pick). */
export function pickForResolve(chain, downUntil, current, now) {
  if (!chain.some((entry) => keyOf(entry) === keyOf(current))) return undefined;
  return chain.find((entry) => entry.providerID === current.providerID && isHealthy(downUntil, entry, now));
}

/** First healthy entry strictly after the current one, any provider (retry pick). */
export function pickForRetry(chain, downUntil, current, now) {
  const index = chain.findIndex((entry) => keyOf(entry) === keyOf(current));
  if (index < 0) return undefined;
  return chain.slice(index + 1).find((entry) => isHealthy(downUntil, entry, now));
}
