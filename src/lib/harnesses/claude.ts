import { record, positiveTokens } from "../validation.js";
import type { Harness, Environment } from "../types.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  prepareClaudeContext,
  pruneBackgroundContexts,
} from "../claude/claude-context.js";
import { copyMcpLogins } from "../claude/claude-mcp-logins.js";
import { prepareClaudeProfile } from "../claude/claude-profile.js";
import { repairClaudeSessions } from "../claude/claude-session-repair.js";
import { API_ROOT } from "../catalog.js";
import { CnError, EXIT } from "../errors.js";
import { hasOption } from "../sessions.js";
import { CLAUDE_KEY_VAR, CLAUDE_ROUTING, claudeSettings } from "./pickers.js";
import { filesIn, lastModelInTranscript, regularFile } from "./recall.js";

const RESUMES = [
  "-c",
  "--continue",
  "-r",
  "--resume",
  "--session-id",
  "--fork-session",
];

const resumes = (forwarded: string[]) =>
  forwarded.some((arg) =>
    RESUMES.some((flag) => arg === flag || arg.startsWith(`${flag}=`)),
  );

// These need a claude.ai subscription sign-in, which a Concentrate session
// does not use, so Claude Code ignores them or fails without saying why.
const SIGN_IN_ONLY = ["--remote-control", "--rc", "--chrome", "--teleport"];

// Keys and sign-in tokens are replaced by Concentrate's key on every launch,
// so clearing them is expected and not worth a line each time.
const QUIET_CLEARED = new Set([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
]);

const listNames = (names: string[]) =>
  names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : names.join("");

// Provider routing in the user's settings would outrank Concentrate, so it is
// removed from cn's copies. Returns the names that were set to something, and
// the env names those settings still choose.
// The model Claude Code uses for auto mode checks on gateways by default.
const CLAUDE_CODE_CLASSIFIER_DEFAULT = "claude-sonnet-5";

// Settings for every cn claude session; the user's own value wins.
const GATEWAY_ENV: Record<string, string> = {
  // /model can switch to a non-Claude model at any time, and those can't load
  // deferred tools through Concentrate, so WebSearch and MCP tools are sent
  // up front.
  ENABLE_TOOL_SEARCH: "false",
  // The per-request attribution line changes the start of the prompt, which
  // would stop the prompt cache from being reused.
  CLAUDE_CODE_ATTRIBUTION_HEADER: "0",
  // The /model list comes from cn, not from probing the gateway.
  CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "0",
  // Model IDs are sent as chosen, never remapped to newer Claude models.
  CLAUDE_CODE_DISABLE_LEGACY_MODEL_REMAP: "1",
};

function scrubCopiedSettings(directory: string) {
  const cleared = new Set<string>();
  const chosen = new Set<string>();
  for (const name of ["settings.json", "settings.local.json"]) {
    const file = path.join(directory, name);
    let data: unknown;
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue; // none, or damaged: Claude reports that itself
    }
    const block = record(record(data).env);
    const found = Object.keys(block).filter((key) =>
      CLAUDE_ROUTING.includes(key),
    );
    for (const key of Object.keys(block))
      if (!found.includes(key)) chosen.add(key);
    if (!found.length) continue;
    for (const key of found) {
      if (block[key] !== "") cleared.add(key);
      delete block[key];
    }
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", {
      mode: 0o600,
    });
  }
  return { cleared, chosen };
}

// Routing set in the user's own Claude settings never reaches cn's copy, but
// it is still worth naming. These files are only read.
function routingInUserSettings(env: Environment) {
  const directory =
    env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), ".claude");
  const found = new Set<string>();
  for (const name of ["settings.json", "settings.local.json"]) {
    let data: unknown;
    try {
      data = JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
    } catch {
      continue;
    }
    const block = record(record(data).env);
    for (const key of CLAUDE_ROUTING)
      if (typeof block[key] === "string" && block[key] !== "") found.add(key);
  }
  return found;
}

// Claude names each transcript after its session ID, under a per-directory folder.
function recallClaudeModel({
  env,
  sessionId,
}: {
  env: Environment;
  sessionId: string;
}) {
  const projects = path.join(
    env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"),
    "projects",
  );
  const file = filesIn(projects, "")
    .map((dir) => path.join(dir, `${sessionId}.jsonl`))
    .find(regularFile);
  return file
    ? lastModelInTranscript(
        file,
        (entry) => entry.type === "assistant" && record(entry.message).model,
      )
    : null;
}

const adapter: Harness = {
  id: "claude",
  label: "Claude Code",
  binary: "claude",
  installHint:
    "Install Claude Code (https://claude.com/claude-code), then run cn claude again.",
  modelFlags: ["--model"],

  async prepare({ executable, model, key, available, forwarded, env, mcp }) {
    if (hasOption(forwarded, "--desktop"))
      throw new CnError(
        "--desktop opens the Claude Desktop app, which needs a claude.ai subscription sign-in and can't run through Concentrate. Run claude --desktop directly instead.",
        EXIT.USAGE,
      );
    const signInOnly = SIGN_IN_ONLY.filter((flag) =>
      hasOption(forwarded, flag),
    );
    if (signInOnly.length)
      console.error(
        `cn: ${listNames(signInOnly)} need${signInOnly.length > 1 ? "" : "s"} a claude.ai subscription sign-in, so ${signInOnly.length > 1 ? "they do" : "it does"} nothing through Concentrate.`,
      );
    const claudeModel = /claude-/i.test(model);
    // Background sessions keep running, and restarting, after cn exits.
    const background = hasOption(forwarded, "--bg", "--background");
    // Pinning the session ID tells cn exactly which transcript is this run's.
    // A resumed session already has an ID, so nothing is remembered for it.
    const sessionId = resumes(forwarded) || background ? null : randomUUID();
    // The key travels in the child's environment only, under a name only cn's helper reads.
    // Auto mode checks run on the session's current model, following /model.
    // The caller can choose another explicitly. Needs 2.1.302+.
    const classifierModel = env.CLAUDE_CODE_AUTO_MODE_MODEL;
    // Seed the startup window, then a session-only mod follows model switches.
    // An explicit user override stays fixed and takes priority.
    const catalogModel =
      available.find((entry) => entry.id === model && entry.context) ||
      available.find(
        (entry) => entry.id === model.split("/").pop() && entry.context,
      );
    const contextTokens =
      env.CLAUDE_CODE_MAX_CONTEXT_TOKENS ||
      (!/claude-|\[1m\]/i.test(model) &&
      positiveTokens(catalogModel?.context) !== null
        ? String(catalogModel?.context)
        : undefined);
    // Claude models are sent as Claude Code expects. Other models cannot return
    // the server-side auto mode checks, so skip them and the notice about them.
    const autoModeServer =
      env.CLAUDE_CODE_AUTO_MODE_SERVER ??
      (/claude-/i.test(model) ? undefined : "0");
    // claude.ai connectors belong to a subscription login, which this session
    // does not use. Without this, Claude Code warns that they are disabled.
    const claudeAiConnectors = env.ENABLE_CLAUDEAI_MCP_SERVERS ?? "false";
    const settings = claudeSettings(API_ROOT, model, available);
    settings.env.ENABLE_CLAUDEAI_MCP_SERVERS = claudeAiConnectors;
    if (autoModeServer !== undefined)
      settings.env.CLAUDE_CODE_AUTO_MODE_SERVER = autoModeServer;
    // Claude Code otherwise sends auto mode checks to claude-sonnet-5 on
    // gateways. Leaving it out of the allowed models makes them use the
    // session's current model instead.
    settings.availableModels = [
      ...new Set([model, ...available.map((entry) => entry.id)]),
    ].filter((id) => id !== CLAUDE_CODE_CLASSIFIER_DEFAULT || id === model);
    // The fresh session plugin takes precedence over any saved catalog/plugin.
    settings.enabledPlugins = { "cn-context@concentrate-cn": false };
    if (classifierModel)
      settings.env.CLAUDE_CODE_AUTO_MODE_MODEL = classifierModel;
    if (env.CLAUDE_CODE_MAX_CONTEXT_TOKENS)
      settings.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = contextTokens;
    const context = prepareClaudeContext({
      executable,
      available,
      forwarded,
      env,
      background,
    });
    let profile;
    let copied;
    try {
      profile = prepareClaudeProfile(env, mcp);
      copied = scrubCopiedSettings(profile.directory);
    } catch (error) {
      context?.cleanup();
      profile?.cleanup();
      throw error;
    }
    try {
      pruneBackgroundContexts(env, profile.directory);
    } catch {
      // Best effort: a later launch tries again.
    }
    const userRouting = routingInUserSettings(env);
    const cleared = CLAUDE_ROUTING.filter(
      (name) =>
        !QUIET_CLEARED.has(name) &&
        (env[name] || copied.cleared.has(name) || userRouting.has(name)),
    );
    if (cleared.length)
      console.error(
        `cn: Cleared ${cleared.join(", ")} so Claude Code uses Concentrate.`,
      );
    const extra: Record<string, string> = {};
    for (const [name, value] of Object.entries(GATEWAY_ENV))
      if (env[name] === undefined && !copied.chosen.has(name))
        extra[name] = value;
    if (!claudeModel) {
      // Claude Code exits when --advisor meets a model without the advisor.
      if (
        hasOption(forwarded, "--advisor") &&
        env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL === undefined
      ) {
        extra.CLAUDE_CODE_DISABLE_ADVISOR_TOOL = "1";
        console.error(
          `cn: The advisor needs a Claude model, so it is off for this ${model} session.`,
        );
      }
    }
    Object.assign(settings.env, extra);
    const loginsNote = copyMcpLogins(env, profile.directory);
    if (loginsNote) console.error(loginsNote);
    settings.hooks = {
      SessionEnd: [{ hooks: [{ type: "command", command: profile.endHook }] }],
    };
    return {
      args: [
        "--settings",
        JSON.stringify(settings),
        "--model",
        model,
        ...(sessionId ? ["--session-id", sessionId] : []),
        ...(context ? ["--plugin-dir", context.directory] : []),
        ...forwarded,
      ],
      env: {
        ANTHROPIC_BASE_URL: API_ROOT,
        CLAUDE_CONFIG_DIR: profile.directory,
        [CLAUDE_KEY_VAR]: key,
        ENABLE_CLAUDEAI_MCP_SERVERS: claudeAiConnectors,
        ...(autoModeServer !== undefined
          ? { CLAUDE_CODE_AUTO_MODE_SERVER: autoModeServer }
          : {}),
        ...(classifierModel
          ? { CLAUDE_CODE_AUTO_MODE_MODEL: classifierModel }
          : {}),
        ...(contextTokens
          ? { CLAUDE_CODE_MAX_CONTEXT_TOKENS: contextTokens }
          : {}),
        ...extra,
      },
      // Drop inherited credentials, routing switches and model overrides.
      unset: [...CLAUDE_ROUTING, "ANTHROPIC_MODEL"],
      recall: () => (sessionId ? recallClaudeModel({ env, sessionId }) : null),
      cleanup() {
        context?.cleanup();
        try {
          const count = repairClaudeSessions({ env, ended: profile.ended });
          if (count < 0 && process.stdin.isTTY && process.stdout.isTTY)
            console.error(
              "cn: Claude did not report the session on exit; diagnostic cleanup was skipped.",
            );
        } catch {
          console.error(
            "cn: Claude session diagnostic cleanup could not be completed.",
          );
        } finally {
          profile.cleanup();
        }
      },
    };
  },
};

export default adapter;
