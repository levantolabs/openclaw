import { createLazyRuntimeModule } from "openclaw/plugin-sdk/lazy-runtime";
import { createProviderApiKeyAuthMethod } from "openclaw/plugin-sdk/provider-auth-api-key";
import {
  buildOpenAICompatibleLiveModels,
  type LiveModelRowProjection,
} from "openclaw/plugin-sdk/provider-catalog-live-runtime";
import { readConfiguredProviderCatalogEntries } from "openclaw/plugin-sdk/provider-catalog-shared";
import { defineSingleProviderPluginEntry } from "openclaw/plugin-sdk/provider-entry";
import { buildProviderReplayFamilyHooks } from "openclaw/plugin-sdk/provider-model-shared";
import { buildProviderToolCompatFamilyHooks } from "openclaw/plugin-sdk/provider-tools";
import { asOptionalRecord } from "openclaw/plugin-sdk/string-coerce-runtime";
import manifest from "./openclaw.plugin.json" with { type: "json" };
import type { SageImageProbe } from "./sage-validation.js";

const LLM_PROVIDER_ID = "levanto-llm";

const loadRuntime = createLazyRuntimeModule(() => import("./decision-provider.runtime.js"));

function readPrice(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

// `GET /v1/models` also lists Sage, which has no chat route. Vendor facts live under
// `levanto.ai`: `api` names the route, prices are dollars per million tokens.
const projectLevantoLiveModels: LiveModelRowProjection = (rows, fallback) => {
  const prices = new Map<string, Record<string, unknown>>();
  const chatRows = rows.flatMap((value) => {
    const row = asOptionalRecord(value);
    const vendor = asOptionalRecord(row?.["levanto.ai"]);
    if (!row || typeof row.id !== "string" || vendor?.api !== "chat") {
      return [];
    }
    const pricing = asOptionalRecord(vendor.pricing);
    if (pricing) {
      prices.set(row.id, pricing);
    }
    return [{ ...row, name: vendor.name, context_length: vendor.context_tokens }];
  });
  const models: ReturnType<typeof buildOpenAICompatibleLiveModels> = [];
  for (const model of buildOpenAICompatibleLiveModels(chatRows, fallback)) {
    const pricing = prices.get(model.id);
    const input = readPrice(pricing?.input);
    const output = readPrice(pricing?.output);
    models.push(
      input === undefined || output === undefined
        ? model
        : {
            ...model,
            cost: {
              input,
              output,
              cacheRead: readPrice(pricing?.cache_read) ?? input,
              cacheWrite: 0,
            },
          },
    );
  }
  return models;
};

// Sage keeps its own `levanto` provider. LLMs are a separate provider that shares its key,
// so chat routes never change the Sage row's transport or capabilities.
export default defineSingleProviderPluginEntry({
  id: "levanto",
  name: "Levanto",
  description: "Sage typed decisions and open-weight LLMs.",
  manifest,
  provider: {
    id: LLM_PROVIDER_ID,
    label: "Levanto LLMs",
    docsPath: "/providers/levanto",
    catalog: {
      discoveryMode: "strict",
      allowExplicitBaseUrl: true,
      liveModelDiscovery: { projectRows: projectLevantoLiveModels },
    },
    augmentModelCatalog: ({ config }) =>
      readConfiguredProviderCatalogEntries({
        config,
        providerId: LLM_PROVIDER_ID,
      }),
    ...buildProviderReplayFamilyHooks({
      family: "openai-compatible",
      dropReasoningFromHistory: false,
    }),
    ...buildProviderToolCompatFamilyHooks("openai"),
  },
  register(api) {
    const probeImage: SageImageProbe = (bytes) => api.runtime.media.getImageMetadata(bytes);
    api.registerDecisionProvider({
      id: "levanto",
      contractVersion: 2,
      async evaluate(batch, context) {
        context.signal.throwIfAborted();
        if (
          context.model.provider !== "levanto" ||
          context.model.id !== "levanto-sage" ||
          context.model.api !== undefined
        ) {
          return { status: "unavailable", reason: "unsupported-input" };
        }
        if (!context.auth.apiKey) {
          // Effective headers never provide a second credential-discovery route.
          return { status: "unavailable", reason: "credentials-unavailable" };
        }
        const { evaluateLevantoDecision } = await loadRuntime();
        context.signal.throwIfAborted();
        return evaluateLevantoDecision(batch, context, probeImage);
      },
      provider: {
        label: "Levanto Sage",
        docsPath: "/providers/levanto",
        authScope: "agent",
        envVars: ["LEVANTO_API_KEY"],
        auth: [
          createProviderApiKeyAuthMethod({
            providerId: "levanto",
            methodId: "api-key",
            label: "Levanto API key",
            optionKey: "levantoApiKey",
            flagName: "--levanto-api-key",
            envVar: "LEVANTO_API_KEY",
            promptMessage: "Enter your Levanto API key",
            // Connecting credentials never changes a conversational or decision model selection.
            wizard: {
              choiceId: "levanto-api-key",
              choiceLabel: "Levanto API key",
              groupId: "levanto",
              groupLabel: "Levanto Sage",
              modelTarget: "utility",
            },
          }),
        ],
      },
    });
  },
});
