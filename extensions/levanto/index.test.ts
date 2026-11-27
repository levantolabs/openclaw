import { registerSingleProviderPlugin } from "openclaw/plugin-sdk/plugin-test-runtime";
import { afterEach, expect, it, vi } from "vitest";
import plugin from "./index.js";
import manifest from "./openclaw.plugin.json" with { type: "json" };

afterEach(() => {
  vi.unstubAllGlobals();
});

it("registers Levanto LLMs as a separate OpenAI-compatible provider that shares the key", async () => {
  const provider = await registerSingleProviderPlugin(plugin);
  expect(provider).toMatchObject({ id: "levanto-llm", label: "Levanto LLMs" });
  expect(manifest.providerAuthAliases).toEqual({ "levanto-llm": "levanto" });
  expect(manifest.modelCatalog.providers["levanto-llm"]).toMatchObject({
    baseUrl: "https://api.levanto.ai/v1",
    api: "openai-completions",
    defaultModel: "auto",
  });
  // Sage keeps its decision-only provider; chat routes never reach its row.
  expect(manifest.modelCatalog.providers.levanto).not.toHaveProperty("api");
  expect(manifest.modelCatalog.discovery).toEqual({ "levanto-llm": "refreshable" });
});

it("lists chat models live with their prices and leaves Sage out of chat", async () => {
  const fetch = vi.fn(async (_input: string | URL) =>
    Response.json({
      object: "list",
      data: [
        { id: "levanto-sage-2", object: "model", "levanto.ai": { api: "sage", name: "Sage" } },
        { id: "auto", object: "model", "levanto.ai": { api: "chat", name: "Auto" } },
        {
          id: "deepseek/deepseek-v4-flash",
          object: "model",
          "levanto.ai": {
            api: "chat",
            name: "DeepSeek V4 Flash",
            pricing: { input: 0.108, cache_read: 0.0216, output: 0.216 },
            context_tokens: 1048576,
          },
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const provider = await registerSingleProviderPlugin(plugin);
  const catalog = await provider.catalog?.run({
    config: {},
    env: {},
    providerIds: ["levanto-llm"],
    resolveProviderApiKey: () => ({ apiKey: "synthetic-levanto-key" }),
    resolveProviderAuth: () => ({
      apiKey: "synthetic-levanto-key",
      discoveryApiKey: "synthetic-levanto-key",
      mode: "api_key",
      source: "env",
    }),
  });
  expect(String(fetch.mock.calls[0]?.[0])).toBe("https://api.levanto.ai/v1/models");
  expect(catalog).toMatchObject({
    provider: { baseUrl: "https://api.levanto.ai/v1", api: "openai-completions" },
  });
  const models = catalog && "provider" in catalog ? (catalog.provider.models ?? []) : [];
  expect(models.map((model) => model.id)).toEqual(["auto", "deepseek/deepseek-v4-flash"]);
  expect(models[1]).toMatchObject({
    name: "DeepSeek V4 Flash",
    contextWindow: 1048576,
    cost: { input: 0.108, output: 0.216, cacheRead: 0.0216, cacheWrite: 0 },
  });
});
