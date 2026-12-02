import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { CnError } from "../errors.js";
import { which } from "../executables.js";
import { isApiKey, isOpenAiModel } from "../safe.js";
import { configDir, readJson, writeJson } from "./settings.js";
import { parseConfig, setConfig } from "./config-formats.js";
import {
  applyNativeSetup,
  hasNativeSetup,
  readConfigFile,
  releaseChangedSetting,
  replaceFile,
  resetNativeSetup,
  withSetupLock,
  type ConfigPlan,
} from "./native-config-store.js";
import { isRecord } from "../validation.js";
import type { Environment, Model } from "../types.js";

export const ZED_PROVIDER = "Concentrate";
// Zed reads an OpenAI-compatible provider's key from an environment variable
// named after the provider: upper snake case plus _API_KEY.
export const ZED_KEY_ENV = "CONCENTRATE_API_KEY";
const DEFAULT_MODEL = "claude-sonnet-5-5";
const PROVIDER_KEY = ["language_models", "openai_compatible", ZED_PROVIDER];
const DEFAULT_KEY = ["agent", "default_model"];

export const ZED_NOTICE =
  process.platform === "darwin"
    ? "Adds a Concentrate provider to Zed's settings and saves your Concentrate API key in the macOS keychain, where Zed reads it. Choose models in Zed's agent panel."
    : `Adds a Concentrate provider to Zed's settings. Zed reads the key from ${ZED_KEY_ENV}, or enter it in Zed's agent settings. Choose models in Zed's agent panel.`;
export const ZED_DONE =
  process.platform === "darwin"
    ? "Done. Open Zed's agent panel and pick a model under Concentrate."
    : `Done. Set ${ZED_KEY_ENV} for Zed or enter your key in Zed's agent settings, then pick a model under Concentrate.`;

const setupDir = (env: Environment) =>
  path.join(configDir(env), "tool-setups", "zed");
const receiptFile = (env: Environment) =>
  path.join(setupDir(env), "restore.json");
const keychainFile = (env: Environment) =>
  path.join(setupDir(env), "keychain.json");

// Zed keeps settings in ~/.config/zed on macOS and in the XDG config
// directory on Linux.
export function zedSettingsFile(
  env: Environment = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const home = path.resolve(env.HOME || os.homedir());
  const base =
    platform !== "darwin" && env.XDG_CONFIG_HOME
      ? env.XDG_CONFIG_HOME
      : path.join(home, ".config");
  return path.join(base, "zed", "settings.json");
}

export const zedConfigured = (env: Environment = process.env) =>
  hasNativeSetup(receiptFile(env));

export const zedApiUrl = (apiRoot: string) => `${apiRoot}/v1`;

// Levels above "none", lowest first.
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

// OpenAI models that Codex runs go to the Responses endpoint, like in Codex.
export const zedUsesResponses = (model: Model) =>
  model.codex && isOpenAiModel(model.id);

// Setting an effort turns on thinking in Zed's agent panel: medium when the
// model offers it, otherwise its lowest level above none.
export function zedReasoningEffort(model: Model) {
  if (!(model.reasoning || model.reasoningSupport)) return undefined;
  const offered = model.efforts ?? [];
  if (offered.includes("medium")) return "medium";
  return EFFORTS.find((level) => offered.includes(level));
}

// Open-weight reasoning models (DeepSeek, Kimi, GLM, Qwen...) expect their
// earlier thinking back as reasoning_content during tool calls. Claude and
// Responses models carry their reasoning differently.
export const zedInterleavedReasoning = (model: Model) =>
  Boolean(model.reasoning || model.reasoningSupport) &&
  !/^claude-/.test(model.id) &&
  !zedUsesResponses(model);

function zedModels(models: Model[]) {
  const tools = [
    ...new Map(
      models
        .filter((model) => model.chat_candidate)
        .map((model) => [model.id, model]),
    ).values(),
  ];
  return tools.map((model) => {
    const effort = zedReasoningEffort(model);
    return {
      name: model.id,
      display_name: model.name,
      // Zed requires a context size; an unknown one gets a safe floor.
      max_tokens: model.context ?? 128000,
      ...(model.output ? { max_output_tokens: model.output } : {}),
      ...(effort ? { reasoning_effort: effort } : {}),
      capabilities: {
        tools: true,
        images: Boolean(model.image),
        parallel_tool_calls: true,
        // Lets Claude and other models reuse the prompt cache between turns.
        prompt_cache_key: true,
        chat_completions: !zedUsesResponses(model),
        interleaved_reasoning: zedInterleavedReasoning(model),
      },
    };
  });
}

// --- macOS keychain -------------------------------------------------------
// Zed saves a provider's key as an internet password whose server is the
// provider's api_url and whose account is "Bearer". The key is passed to
// `security` on stdin, never on its command line.

function security(env: Environment) {
  return which("security", env.PATH) ?? "/usr/bin/security";
}

const quoted = (value: string) => {
  if (/["\\\n]/.test(value))
    throw new CnError("Cannot save a value with quotes in the keychain.");
  return `"${value}"`;
};

function keychainCommand(command: string, env: Environment) {
  const result = spawnSync(security(env), ["-i"], {
    input: `${command}\n`,
    encoding: "utf8",
    timeout: 15000,
  });
  return result.status === 0;
}

function keychainHas(server: string, env: Environment) {
  const result = spawnSync(
    security(env),
    ["find-internet-password", "-s", server, "-a", "Bearer"],
    { encoding: "utf8", timeout: 15000 },
  );
  return result.status === 0;
}

// Zed installs that may read the key without asking.
function zedApps(env: Environment) {
  const home = path.resolve(env.HOME || os.homedir());
  return [
    "/Applications/Zed.app",
    "/Applications/Zed Preview.app",
    path.join(home, "Applications", "Zed.app"),
    path.join(home, "Applications", "Zed Preview.app"),
  ].filter((app) => fs.existsSync(app));
}

const keyHash = (key: string) => createHash("sha256").update(key).digest("hex");

// Changing an existing item's trusted apps makes macOS ask for the login
// password, so cn replaces only its own item, and only when the key changed.
function saveKeychainKey(server: string, key: string, env: Environment) {
  if (!isApiKey(key)) throw new CnError("The saved API key is not valid.");
  const saved = readJson(keychainFile(env));
  const exists = keychainHas(server, env);
  if (exists && (saved.created !== true || saved.keyHash === keyHash(key)))
    return;
  const trusted = zedApps(env)
    .map((app) => ` -T ${quoted(app)}`)
    .join("");
  const add = `add-internet-password -s ${quoted(server)} -a Bearer -w ${quoted(key)}${trusted}`;
  const remove = `delete-internet-password -s ${quoted(server)} -a Bearer`;
  if (!keychainCommand(exists ? `${remove}\n${add}` : add, env))
    throw new CnError(
      "Could not save the key in the macOS keychain for Zed. Unlock the login keychain and retry.",
    );
  writeJson(keychainFile(env), { ...saved, keyHash: keyHash(key) });
}

// --- Configure / Reset ----------------------------------------------------

export function configureZed(
  apiRoot: string,
  key: string,
  models: Model[],
  env: Environment = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const available = zedModels(models);
  if (!available.length)
    throw new CnError(
      "No tool-calling models are available for Zed; nothing was changed.",
    );
  const file = zedSettingsFile(env, platform);
  const server = zedApiUrl(apiRoot);
  return withSetupLock(setupDir(env), () => {
    // A default model the user has since chosen in Zed is theirs.
    releaseChangedSetting(receiptFile(env), [file], file, DEFAULT_KEY);
    const current = parseConfig(readConfigFile(file) ?? "", "json");
    const agent = current.agent;
    const hasDefault = isRecord(agent) && agent.default_model !== undefined;
    const model =
      available.find((entry) => entry.name === DEFAULT_MODEL)?.name ??
      available[0].name;
    const plan: ConfigPlan = {
      file,
      format: "json",
      changes: [
        {
          key: PROVIDER_KEY,
          value: { api_url: server, available_models: available },
        },
        ...(hasDefault
          ? []
          : [
              {
                key: DEFAULT_KEY,
                value: { provider: ZED_PROVIDER, model },
              },
            ]),
      ],
    };
    if (platform === "darwin") {
      // Record whether the entry was ours before writing it, so Reset never
      // removes a key the user saved in Zed themselves.
      if (readJson(keychainFile(env)).server !== server)
        writeJson(keychainFile(env), {
          version: 1,
          server,
          created: !keychainHas(server, env),
        });
    }
    applyNativeSetup(receiptFile(env), [plan]);
    if (platform === "darwin") saveKeychainKey(server, key, env);
    return file;
  });
}

// Model choices in Zed's agent settings name their provider. Once Reset has
// removed the Concentrate provider, choices that still name it point at
// nothing, so they go too. A Concentrate provider the user kept is left alone.
const MODEL_CHOICES = [
  "default_model",
  "inline_assistant_model",
  "commit_message_model",
  "thread_summary_model",
];
const MODEL_LISTS = ["favorite_models", "inline_alternatives"];

function dropConcentrateChoices(file: string) {
  const text = readConfigFile(file);
  if (text === null) return;
  const doc = parseConfig(text, "json");
  const models = doc.language_models;
  const compatible = isRecord(models) ? models.openai_compatible : undefined;
  if (isRecord(compatible) && compatible[ZED_PROVIDER] !== undefined) return;
  const agent = doc.agent;
  if (!isRecord(agent)) return;
  const ours = (choice: unknown) =>
    isRecord(choice) && choice.provider === ZED_PROVIDER;
  let next = text;
  const left = { ...agent };
  for (const name of MODEL_CHOICES) {
    if (!ours(agent[name])) continue;
    next = setConfig(next, "json", ["agent", name], undefined);
    delete left[name];
  }
  for (const name of MODEL_LISTS) {
    const list = agent[name];
    if (!Array.isArray(list) || !list.some(ours)) continue;
    next = setConfig(
      next,
      "json",
      ["agent", name],
      list.filter((choice) => !ours(choice)),
    );
  }
  if (next === text) return;
  if (!Object.keys(left).length)
    next = setConfig(next, "json", ["agent"], undefined);
  replaceFile(file, next);
}

export function resetZed(
  env: Environment = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const file = zedSettingsFile(env, platform);
  return withSetupLock(setupDir(env), () => {
    releaseChangedSetting(receiptFile(env), [file], file, DEFAULT_KEY);
    const result = resetNativeSetup(receiptFile(env), [file]);
    dropConcentrateChoices(file);
    const saved = readJson(keychainFile(env));
    if (typeof saved.server === "string") {
      if (
        platform === "darwin" &&
        saved.created === true &&
        keychainHas(saved.server, env) &&
        !keychainCommand(
          `delete-internet-password -s ${quoted(saved.server)} -a Bearer`,
          env,
        )
      )
        throw new CnError(
          "Zed's settings were reset, but its key could not be removed from the macOS keychain. Unlock the login keychain and run cn reset zed again.",
        );
      fs.rmSync(keychainFile(env), { force: true });
      return { ...result, reset: true };
    }
    return result;
  });
}

// A new cn key replaces the copy Zed reads from the keychain.
export function refreshZedKey(
  apiRoot: string,
  key: string,
  env: Environment = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  if (platform !== "darwin") return;
  const server = zedApiUrl(apiRoot);
  withSetupLock(setupDir(env), () => saveKeychainKey(server, key, env));
}
