import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CnError } from "../errors.js";
import { appHeaders } from "../harnesses/app-headers.js";
import { adaptiveClaude, claudeOnMessages } from "../harnesses/pickers.js";
import { modelEfforts } from "../model-metadata.js";
import { positiveTokens } from "../validation.js";
import { configDir } from "./settings.js";
import {
  applyNativeSetup,
  hasNativeSetup,
  refreshNativeValue,
  resetNativeSetup,
  withSetupLock,
} from "./native-config-store.js";
import type { Environment, Model } from "../types.js";

// DeepSeek Harness resolves a provider's apiKeyEnv from the refs in its
// credentials file before the environment.
export const DSH_KEY_REF = "CONCENTRATE_API_KEY";
export const DSH_NOTICE =
  "Adds Concentrate providers to DeepSeek Harness and saves your Concentrate API key in its credentials file. Choose models in its model picker.";
export const DSH_DONE =
  "Done. Quit and reopen DeepSeek Harness, then pick a model under Concentrate.";

const setupDir = (env: Environment) =>
  path.join(configDir(env), "tool-setups", "dsh");
const receiptFile = (env: Environment) =>
  path.join(setupDir(env), "restore.json");

// The desktop app runs the "desktop" profile in $DSH_HOME, or ~/.dsh.
export function dshFiles(env: Environment = process.env) {
  const home = env.DSH_HOME
    ? path.resolve(env.DSH_HOME)
    : path.join(path.resolve(env.HOME || os.homedir()), ".dsh");
  const profile = path.join(home, "profiles", "desktop");
  return {
    profile,
    patch: path.join(profile, "cordis.patch.yml"),
    credentials: path.join(home, ".credentials.yaml"),
  };
}

export const dshConfigured = (env: Environment = process.env) =>
  hasNativeSetup(receiptFile(env));

// Only listed levels are offered; "off" is offered when the model accepts none.
function reasoningEfforts(model: Model) {
  if (!model.reasoning) return undefined;
  const efforts = modelEfforts(model) ?? [];
  const levels = Object.fromEntries(
    efforts.filter((level) => level !== "none").map((level) => [level, level]),
  );
  if (!Object.keys(levels).length) return undefined;
  return efforts.includes("none") ? { off: "none", ...levels } : levels;
}

function dshModel(model: Model) {
  const contextWindow = positiveTokens(model.context);
  const maxTokens = positiveTokens(model.output);
  const efforts = reasoningEfforts(model);
  return {
    id: model.id,
    name: model.name,
    input: model.image ? ["text", "image"] : ["text"],
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    ...(efforts ? { reasoningEfforts: efforts } : {}),
    ...(efforts && claudeOnMessages(model.id) && adaptiveClaude(model.id)
      ? { compat: { forceAdaptiveThinking: true } }
      : {}),
  };
}

// A provider speaks one API, so Claude gets its own on the Messages endpoint.
export function dshProviders(apiRoot: string, models: Model[]) {
  const chat = [
    ...new Map(
      models
        .filter((model) => model.chat_candidate)
        .map((model) => [model.id, model]),
    ).values(),
  ];
  const routes = [
    {
      route: "concentrate",
      displayName: "Concentrate",
      api: "openai-responses",
      baseURL: `${apiRoot}/v1`,
      models: chat.filter((model) => !claudeOnMessages(model.id)),
    },
    {
      route: "concentrate-claude",
      displayName: "Concentrate Claude",
      api: "anthropic-messages",
      baseURL: apiRoot,
      models: chat.filter((model) => claudeOnMessages(model.id)),
    },
  ];
  return Object.fromEntries(
    routes
      .filter(({ models }) => models.length)
      .map(({ route, models, ...provider }) => [
        route,
        {
          ...provider,
          apiKeyEnv: DSH_KEY_REF,
          headers: appHeaders("dsh"),
          // DeepSeek Harness otherwise assumes 1M tokens of context.
          defaultContextWindow: 128000,
          models: models.map(dshModel),
        },
      ]),
  );
}

export function configureDsh(
  apiRoot: string,
  key: string,
  models: Model[],
  env: Environment = process.env,
) {
  const files = dshFiles(env);
  if (!fs.existsSync(path.join(files.profile, "package.json")))
    throw new CnError(
      "Open DeepSeek Harness once before configuring it, so it creates its settings.",
    );
  const providers = Object.entries(dshProviders(apiRoot, models));
  if (!providers.length)
    throw new CnError(
      "No tool-calling models are available for DeepSeek Harness; nothing was changed.",
    );
  return withSetupLock(setupDir(env), () => {
    applyNativeSetup(receiptFile(env), [
      {
        file: files.patch,
        format: "cordis",
        changes: providers.map(([route, value]) => ({
          key: ["llm-pi-ai", "config", "providers", route],
          value,
        })),
      },
      {
        file: files.credentials,
        format: "yaml",
        changes: [
          // DSH rejects a credentials file without its version; Reset keeps it
          // while DSH's own entries remain.
          { key: ["version"], value: 1, retainOnEditedFile: true },
          { key: ["refs", DSH_KEY_REF], value: key },
        ],
      },
    ]);
    return files.patch;
  });
}

export function resetDsh(env: Environment = process.env) {
  const files = dshFiles(env);
  return withSetupLock(setupDir(env), () =>
    resetNativeSetup(receiptFile(env), [files.patch, files.credentials]),
  );
}

export function refreshDshKey(key: string, env: Environment = process.env) {
  const files = dshFiles(env);
  const refreshed = withSetupLock(setupDir(env), () =>
    refreshNativeValue(
      receiptFile(env),
      [files.patch, files.credentials],
      files.credentials,
      ["refs", DSH_KEY_REF],
      key,
    ),
  );
  if (!refreshed)
    throw new CnError(
      "Its saved key was edited outside cn. Run cn reset dsh, then cn configure dsh.",
    );
}
