import { createDecipheriv, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeJson } from "../config/settings.js";
import { which } from "../executables.js";
import type { Environment } from "../types.js";
import { errorCode, isRecord, record } from "../validation.js";

// Claude Code's secure storage, as of 2.1.333: on macOS a keychain item it
// reads and writes with `security`; elsewhere .credentials.json.
const SERVICE = "Claude Code-credentials";
const KEYS = ["mcpOAuth", "mcpOAuthClientConfig"];
const NOT_FOUND = 44;
// Longer `security -i` lines fail; Claude would pass the secret in argv instead.
const LINE_LIMIT = 4000;
const TIMEOUT = 5000;
// Claude holds this lock (a proper-lockfile directory) around credential writes.
const LOCK = ".storage-write.lock";
const STALE_LOCK_MS = 15000;

type Document = Record<string, unknown>;

// Claude's keychain item for a config directory other than the default one.
const service = (directory: string) =>
  `${SERVICE}-${createHash("sha256").update(directory.normalize("NFC")).digest("hex").slice(0, 8)}`;

function account(env: Environment) {
  let name = env.USER;
  try {
    name ||= os.userInfo().username;
  } catch {
    // no login name: Claude's fallback below
  }
  return name && /^[a-zA-Z0-9._-]+$/.test(name) ? name : "claude-code-user";
}

const parse = (text: string): Document | null => {
  try {
    const value: unknown = JSON.parse(text.trim() || "{}");
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

// The item's text, null when there is none, undefined when it can't be read.
function readItem(security: string, name: string, env: Environment) {
  const result = spawnSync(
    security,
    ["find-generic-password", "-a", account(env), "-w", "-s", name],
    { encoding: "utf8", timeout: TIMEOUT, stdio: ["ignore", "pipe", "ignore"] },
  );
  if (result.status === NOT_FOUND) return null;
  return result.status === 0 ? result.stdout : undefined;
}

// Claude moves sign-ins from a long item to an encrypted overflow item, keyed
// from the main one. Merged as Claude does: the main item's entry wins.
function withOverflow(
  item: Document,
  security: string,
  name: string,
  env: Environment,
) {
  const { slot, key } = record(item.keychainOverflow);
  if ((slot !== "a" && slot !== "b") || typeof key !== "string") return item;
  const sealed = readItem(security, `${name}-overflow-${slot}`, env);
  let sections: Document;
  try {
    const data = Buffer.from(sealed?.trim() ?? "", "base64");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(key, "base64"),
      data.subarray(0, 12),
      { authTagLength: 16 },
    );
    decipher.setAuthTag(data.subarray(-16));
    const text =
      decipher.update(data.subarray(12, -16), undefined, "utf8") +
      decipher.final("utf8");
    sections = record(JSON.parse(text));
  } catch {
    return item; // gone or unreadable: Claude sees only the main item too
  }
  const full = { ...item };
  for (const section of KEYS) {
    const merged = { ...record(sections[section]) };
    for (const [server, entry] of Object.entries(record(item[section])))
      if (
        section !== "mcpOAuth" ||
        record(entry).accessToken ||
        !merged[server]
      )
        merged[server] = entry;
    full[section] = merged;
  }
  return full;
}

function readFile(directory: string) {
  try {
    return parse(
      fs.readFileSync(path.join(directory, ".credentials.json"), "utf8"),
    );
  } catch (error) {
    return errorCode(error) === "ENOENT" ? {} : null;
  }
}

const hasToken = (entry: Document) =>
  Boolean(entry.accessToken) || Boolean(entry.refreshToken);

function isLogin(entry: unknown): entry is Document {
  if (!isRecord(entry)) return false;
  const { accessToken, refreshToken, expiresAt } = entry;
  return (
    [accessToken, refreshToken].every(
      (token) => token === undefined || typeof token === "string",
    ) &&
    (expiresAt === undefined || Number.isFinite(expiresAt)) &&
    hasToken(entry)
  );
}

const expiresAt = (entry: unknown) => {
  const value = record(entry).expiresAt;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
};

/**
 * Merges plain Claude's MCP sign-ins into the profile's credentials. As in Ori,
 * the source's sign-in wins unless the profile's has a token that expires
 * later; client secrets move with their sign-in; nothing else changes. A server
 * is added only if the result still `fits`; `skipped` counts those left out.
 * `current` is the profile's credentials including any overflow item.
 */
export function mergeMcpLogins(
  source: Document,
  target: Document,
  fits: (document: Document) => boolean = () => true,
  current: Document = target,
) {
  const logins = record(source.mcpOAuth);
  const configs = record(source.mcpOAuthClientConfig);
  const servers = [
    ...new Set([
      ...Object.keys(logins).filter((server) => isLogin(logins[server])),
      ...Object.keys(configs),
    ]),
  ].sort();
  let merged = target;
  let skipped = 0;
  for (const server of servers) {
    const theirs = isLogin(logins[server]) ? logins[server] : undefined;
    const ours = record(current.mcpOAuth)[server];
    if (isLogin(ours) && expiresAt(ours) > expiresAt(theirs)) continue;
    const next = { ...merged };
    if (theirs)
      next.mcpOAuth = { ...record(merged.mcpOAuth), [server]: theirs };
    const clientConfigs = { ...record(merged.mcpOAuthClientConfig) };
    if (server in configs) clientConfigs[server] = configs[server];
    else if (theirs) delete clientConfigs[server]; // belonged to the old client
    if (Object.keys(clientConfigs).length || "mcpOAuthClientConfig" in merged)
      next.mcpOAuthClientConfig = clientConfigs;
    if (JSON.stringify(next) === JSON.stringify(merged)) continue;
    if (fits(next)) merged = next;
    else skipped++;
  }
  return { merged, skipped };
}

// The line Claude itself sends `security -i`, with non-ASCII escaped as it does.
function addLine(name: string, env: Environment, document: Document) {
  const json = JSON.stringify(document).replace(
    /[^\x20-\x7e]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  const hex = Buffer.from(json, "utf8").toString("hex");
  return `add-generic-password -U -a "${account(env)}" -s "${name}" -X "${hex}"\n`;
}

// Null while a running Claude holds the lock; it refreshes the lock's mtime.
function lock(directory: string) {
  const file = path.join(directory, LOCK);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(file);
      return () => fs.rmSync(file, { recursive: true, force: true });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      if (Date.now() - fs.statSync(file).mtimeMs < STALE_LOCK_MS) return null;
      fs.rmSync(file, { recursive: true, force: true });
    }
  }
  return null;
}

/**
 * Copies plain Claude's MCP server sign-ins into cn's Claude profile, one way.
 * Never the claude.ai login or other credentials. Returns a line for the user
 * when something couldn't be copied, or null; it never blocks the launch.
 */
export function copyMcpLogins(
  env: Environment,
  profile: string,
  platform: string = process.platform,
) {
  // Set by the user, it already points the profile at the same storage.
  if (env.CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined) return null;
  const home = env.HOME || os.homedir();
  const source = env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
  if (path.resolve(source) === path.resolve(profile)) return null;
  const keychain = platform === "darwin";
  // Claude runs `security` from PATH; without it, Claude has no keychain either.
  const security = keychain ? which("security", env.PATH ?? "") : null;
  if (keychain && !security) return null;
  const sourceItem = env.CLAUDE_CONFIG_DIR ? service(source) : SERVICE;
  const targetItem = service(profile);
  const failed = "cn: couldn't copy your MCP sign-ins from Claude this time.";
  try {
    let theirs: Document | null;
    if (security) {
      const text = readItem(security, sourceItem, env);
      if (text === undefined) return null; // locked or denied: try next launch
      theirs = text === null ? readFile(source) : parse(text);
      if (theirs) theirs = withOverflow(theirs, security, sourceItem, env);
    } else {
      theirs = readFile(source);
    }
    if (!theirs || !KEYS.some((key) => isRecord(theirs[key]))) return null;
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    const unlock = lock(profile);
    if (!unlock) return null;
    try {
      let ours: Document | null;
      let current: Document | null;
      if (security) {
        const text = readItem(security, targetItem, env);
        if (text === undefined) return null;
        ours = text === null ? {} : parse(text);
        current = ours && withOverflow(ours, security, targetItem, env);
      } else {
        ours = current = readFile(profile);
      }
      if (!ours || !current) return failed; // damaged: left for Claude to handle
      const fits = (document: Document) =>
        !security ||
        Buffer.byteLength(addLine(targetItem, env, document)) < LINE_LIMIT;
      const { merged, skipped } = mergeMcpLogins(theirs, ours, fits, current);
      if (merged !== ours) {
        if (security) {
          const result = spawnSync(security, ["-i"], {
            input: addLine(targetItem, env, merged),
            timeout: TIMEOUT,
            stdio: ["pipe", "ignore", "ignore"],
          });
          if (result.status !== 0) return failed;
        } else {
          writeJson(path.join(profile, ".credentials.json"), merged);
        }
      }
      return skipped
        ? `cn: ${skipped} MCP sign-in${skipped === 1 ? "" : "s"} from Claude didn't fit in cn's keychain item; sign in with /mcp.`
        : null;
    } finally {
      unlock();
    }
  } catch {
    return failed;
  }
}
