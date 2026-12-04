import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configDir, readClaudeSync, writeJson } from "../config/settings.js";
import {
  SHARED_DIRS,
  SHARED_FILES,
  copyShared,
  fixPluginPaths,
  linkShared,
  removeStale,
} from "./claude-share.js";
import { SETTINGS_FILES, syncSettings } from "./claude-settings.js";
import type { Environment, McpServers } from "../types.js";
import { isRecord, record } from "../validation.js";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

// One device ID for every cn claude launch, kept with cn's own state.
function deviceId(env: Environment) {
  const file = path.join(configDir(env), "claude-device-id");
  try {
    const saved = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(saved)) return saved;
  } catch {
    // not created yet
  }
  const id = randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, id + "\n", { mode: 0o600 });
  } catch {
    // Unsaved, this launch still works; the next one picks a new ID.
  }
  return id;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const readQuietly = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined; // first launch, or a damaged copy: nothing to carry
  }
};

// Finishing Claude's welcome (theme, security notes, terminal setup) is
// recorded here. The user's own file wins; without one, keep the profile's.
const WELCOME = ["hasCompletedOnboarding", "lastOnboardingVersion"];

const serverNames = (value: unknown) =>
  Object.keys(record(record(value).mcpServers));

// Servers added under cn are the ones neither the user's file nor the org had
// at the last launch, so a removed server stays removed. The user's file wins.
const carryServers = (
  to: Record<string, unknown>,
  from: unknown,
  userHad: unknown[],
) => {
  const added = Object.entries(record(record(from).mcpServers)).filter(
    ([name]) => !userHad.includes(name),
  );
  const merged = { ...Object.fromEntries(added), ...record(to.mcpServers) };
  if (Object.keys(merged).length) to.mcpServers = merged;
};

// Claude saves .mcp.json approvals, folder trust and MCP servers added under
// cn in the profile's copy. Carry them onto the user's file between launches.
function carryApprovals(
  state: Record<string, unknown>,
  file: string,
  userServersFile: string,
  org: McpServers,
) {
  const previous = readQuietly(file);
  const userHad = readQuietly(userServersFile);
  writeJson(userServersFile, {
    mcpServers: serverNames(state),
    projects: Object.fromEntries(
      Object.entries(record(state.projects)).map(([dir, value]) => [
        dir,
        serverNames(value),
      ]),
    ),
    org: Object.keys(org),
  });
  for (const key of WELCOME)
    if (!(key in state) && key in record(previous))
      state[key] = record(previous)[key];
  // No record yet (first launch on this version): carry no servers, as before.
  if (isRecord(userHad))
    carryServers(state, previous, [
      ...list(userHad.mcpServers),
      ...list(userHad.org),
    ]);
  if (Object.keys(org).length)
    state.mcpServers = { ...org, ...record(state.mcpServers) };
  const projects = record(state.projects);
  for (const [dir, value] of Object.entries(
    record(record(previous).projects),
  )) {
    if (!isRecord(value)) continue;
    const from = value;
    const to = record(projects[dir]);
    for (const key of ["enabledMcpjsonServers", "disabledMcpjsonServers"]) {
      const merged = [...new Set([...list(to[key]), ...list(from[key])])];
      if (merged.length) to[key] = merged;
    }
    if (from.hasTrustDialogAccepted === true) to.hasTrustDialogAccepted = true;
    if (isRecord(userHad))
      carryServers(to, from, list(record(userHad.projects)[dir]));
    projects[dir] = to;
  }
  state.projects = projects;
}

export const claudeProfileDir = (env: Environment) =>
  path.join(configDir(env), "claude-profile");

// Claude writes /model selections to its user settings even when launched with
// --settings, so cn keeps its own permanent profile; sign-ins made there last.
export function prepareClaudeProfile(env: Environment, mcp: McpServers = {}) {
  const home = env.HOME || os.homedir();
  const source = path.resolve(
    env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"),
  );
  const directory = claudeProfileDir(env);
  const sync = readClaudeSync(env);
  const scratch = (name: string) =>
    path.join(directory, `.${name}.cn-${randomBytes(6).toString("hex")}`);
  const ended = path.join(
    os.tmpdir(),
    `cn-claude-ended-${randomBytes(8).toString("hex")}`,
  );
  // Old copies are deleted at exit, not at launch, to keep startup fast.
  const old: string[] = [];
  const sharing = {
    directory,
    source,
    backups: path.join(configDir(env), "claude-profile-backups"),
    scratch,
    old,
  };
  // On, settings sync both ways, except each side's model and connection
  // (see claude-settings.ts). Off, the user's changes reach cn's copy only.
  const recordFile = path.join(configDir(env), "claude-user-settings.json");
  const syncAllSettings = (launching: boolean) => {
    const had = record(readQuietly(recordFile));
    const synced = { ...record(had.synced) };
    const next: Record<string, unknown> = { ...had, synced };
    for (const name of SETTINGS_FILES) {
      const base = syncSettings(
        sharing,
        name,
        { base: synced[name], legacy: had[name] },
        { writeUser: sync, warn: launching },
      );
      if (base === undefined) continue;
      synced[name] = base;
      delete next[name]; // the record of older versions
    }
    writeJson(recordFile, next);
  };
  const cleanup = () => {
    for (const file of [ended, ...old])
      fs.rmSync(file, { recursive: true, force: true });
    if (!sync) return;
    try {
      fixPluginPaths(directory, source); // so plain claude finds them now
      syncAllSettings(false);
    } catch {
      // done at the next launch
    }
  };
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    removeStale(directory);
    // On, customizations are shared through links, so what is installed or
    // edited under cn is in the user's own setup too. Off, cn keeps its own
    // copy: the user's new things are added, and cn's own stay.
    for (const name of [...SHARED_DIRS, ...SHARED_FILES])
      (sync ? linkShared : copyShared)(sharing, name);
    // On, plain claude must find plugins installed under cn; off, cn's copy
    // must point at its own plugins, or Claude refuses to update them.
    if (sync) fixPluginPaths(directory, source);
    else fixPluginPaths(source, directory, true);
    syncAllSettings(true);
    // An explicit CLAUDE_CONFIG_DIR moves Claude's global state file into it.
    const global = env.CLAUDE_CONFIG_DIR
      ? path.join(source, ".claude.json")
      : path.join(home, ".claude.json");
    const profileState = path.join(directory, ".claude.json");
    let state: Record<string, unknown> | null = {};
    if (fs.existsSync(global)) {
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(global, "utf8"));
        state = isRecord(parsed) ? parsed : null;
      } catch {
        state = null;
      }
    }
    if (state) {
      carryApprovals(
        state,
        profileState,
        path.join(configDir(env), "claude-user-mcp-servers.json"),
        mcp,
      );
      // Claude sends a device ID with every request, and Concentrate's prompt
      // cache follows it. Without the user's own, Claude would invent a new one
      // each launch, so every session would start from a cold cache.
      if (!(typeof state.userID === "string" && state.userID))
        state.userID = deviceId(env);
      // Claude's notice about auto mode classifier billing describes
      // Anthropic's own billing, which doesn't apply through Concentrate. It
      // reappears whenever Claude publishes a newer notice than the last one
      // dismissed, so mark it seen at each launch. Only cn's copy changes.
      state.autoModeClassifierBillingNoticeAcknowledgedAt = Date.now();
      writeJson(profileState, state);
    } else {
      fs.copyFileSync(global, profileState); // left damaged, as Claude would see it
    }
    const projects = path.join(source, "projects");
    fs.mkdirSync(projects, { recursive: true, mode: 0o700 });
    const link = path.join(directory, "projects");
    const relink = scratch("projects");
    fs.symlinkSync(projects, relink, "dir");
    fs.renameSync(relink, link); // atomic, so a running session never loses it
    // SessionEnd identifies the conversation even when Claude's own picker or
    // /resume switches sessions. Record only IDs; the parent repairs after exit.
    const hook = path.join(directory, "cn-session-end.cjs");
    const rewrite = scratch("hook");
    fs.writeFileSync(
      rewrite,
      `const fs = require("node:fs");\ntry { const data = JSON.parse(fs.readFileSync(0, "utf8")); if (typeof data.session_id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(data.session_id)) fs.appendFileSync(process.argv[2], data.session_id + "\\n", { mode: 0o600 }); } catch {}\n`,
      { mode: 0o600 },
    );
    fs.renameSync(rewrite, hook); // a running session may be reading it
    const endHook = [process.execPath, hook, ended].map(shellQuote).join(" ");
    return { directory, ended, cleanup, endHook };
  } catch (error) {
    cleanup();
    throw error;
  }
}
