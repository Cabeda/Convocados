// Enforces the factory config's runtime.modelChain (see
// scripts/factory/model-chain.mjs for the rules). Project plugins under
// .opencode/plugins/ load automatically in every session started from this
// checkout — including the factory's unattended runs — so no workflow needs
// to pass this chain explicitly. Workflows pass --model "$FACTORY_MODEL";
// that variable must name the chain head, and this plugin takes over from
// there when a model is unavailable.
import { Plugin } from "@opencode/plugin";
import { loadConfig } from "../../scripts/factory/config.mjs";
import {
  isUnavailableError,
  parseModelChain,
  pickForResolve,
  pickForRetry,
} from "../../scripts/factory/model-chain.mjs";

const COOLDOWN_MS = 5 * 60_000;
const keyOf = (model) => `${model.providerID}/${model.id}`;

function loadChain() {
  // The shared loader resolves this checkout's factory.yaml (or legacy
  // factory.json) relative to scripts/factory/ and applies FACTORY_* env
  // overrides on top — the same view every factory script gets.
  try {
    return parseModelChain(loadConfig().runtime?.modelChain);
  } catch {
    return undefined;
  }
}

export default Plugin.define({
  id: "model-fallback",

  async setup(ctx) {
    let chain;
    try {
      chain = loadChain(ctx);
    } catch (error) {
      console.log(`[model-fallback] disabled: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!chain) {
      console.log("[model-fallback] no factory.json modelChain found; disabled");
      return;
    }
    console.log(`[model-fallback] chain loaded: ${chain.map(keyOf).join(" -> ")}`);

    const downUntil = new Map();

    await ctx.session.hook("retry", async (event) => {
      if (!chain.some((entry) => keyOf(entry) === keyOf(event.model))) return;
      if (!isUnavailableError(event.error)) return;
      const now = Date.now();
      downUntil.set(keyOf(event.model), now + COOLDOWN_MS);
      const next = pickForRetry(chain, downUntil, event.model, now);
      if (!next) return;
      try {
        await ctx.session.switchModel({
          sessionID: event.sessionID,
          model: { providerID: next.providerID, id: next.id },
        });
      } catch (error) {
        console.log(`[model-fallback] switch failed: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      console.log(`[model-fallback] ${keyOf(event.model)} unavailable; switched session to ${keyOf(next)}`);
      event.decision = { retry: true, delay: 250 };
    });

    await ctx.session.hook("experimental.model.resolve", (event) => {
      if (event.kind === "title") return;
      const pick = pickForResolve(chain, downUntil, event.model, Date.now());
      if (pick && keyOf(pick) !== keyOf(event.model)) {
        event.model = { providerID: pick.providerID, id: pick.id };
      }
    });
  },
})
