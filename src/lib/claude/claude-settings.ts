import fs from "node:fs";
import path from "node:path";
import { PERMANENT_CLAUDE_PLUGIN } from "./claude-permanent.js";
import { backup, writeAtomic, type Sharing } from "./claude-share.js";
import { CLAUDE_BLANKED, CLAUDE_KEY_VAR } from "../harnesses/pickers.js";
import { errorCode, isRecord, record } from "../validation.js";

type Settings = Record<string, unknown>;

export const SETTINGS_FILES = ["settings.json", "settings.local.json"];

// Each side keeps its own model choice and connection: cn's must not reach
// the user's settings, and the user's must not steer cn's sessions.
const OWN_KEYS = ["model", "apiKeyHelper", "availableModels", "modelPicker"];
const OWN_ENTRIES: Record<string, string[]> = {
  enabledPlugins: [PERMANENT_CLAUDE_PLUGIN],
  extraKnownMarketplaces: [PERMANENT_CLAUDE_PLUGIN.split("@")[1] ?? ""],
};
// Credentials and routing, plus what cn sets for each launch.
const OWN_ENV = [
  ...CLAUDE_BLANKED,
  CLAUDE_KEY_VAR,
  "ENABLE_CLAUDEAI_MCP_SERVERS",
  "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
];
const ownEnv = (name: string) =>
  OWN_ENV.includes(name) ||
  name.startsWith("ANTHROPIC_") ||
  name.startsWith("CLAUDE_CODE_AUTO_MODE_");
const own = (key: string, entry?: string) =>
  entry === undefined
    ? OWN_KEYS.includes(key)
    : key === "env"
      ? ownEnv(entry)
      : (OWN_ENTRIES[key] ?? []).includes(entry);

const strip = (key: string, value: unknown) =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(([entry]) => !own(key, entry)),
      )
    : value;

// The part of a settings file that is synced: what the record keeps.
export const shared = (settings: Settings): Settings =>
  Object.fromEntries(
    Object.entries(settings)
      .filter(([key]) => !own(key))
      .map(([key, value]) => [key, strip(key, value)]),
  );

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted(value[key])]),
        )
      : value;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// Changed on one side only: that side's value. Changed on both: the user's.
const pick = (base: unknown, user: unknown, cn: unknown) =>
  !same(user, base) ? user : !same(cn, base) ? cn : user;

const put = (to: Settings, key: string, value: unknown) => {
  if (same(to[key], value)) return; // keeps the file's own key order
  if (value === undefined) delete to[key];
  else to[key] = value;
};

// A three-way merge of both sides against the user's synced settings at the
// last sync. Objects such as enabledPlugins, permissions and env merge entry
// by entry, so separate changes on each side both survive.
export function mergeSettings(base: Settings, user: Settings, cn: Settings) {
  const sides = [structuredClone(user), structuredClone(cn)];
  const keys = new Set([user, cn, base].flatMap((side) => Object.keys(side)));
  for (const key of keys) {
    if (own(key)) continue;
    const values = [base[key], user[key], cn[key]];
    const present = values.filter((value) => value !== undefined);
    if (!present.every(isRecord)) {
      const value = pick(
        strip(key, base[key]),
        strip(key, user[key]),
        strip(key, cn[key]),
      );
      for (const side of sides) put(side, key, value);
      continue;
    }
    const [b, u, c] = values.map(record);
    const entries = new Set([u, c, b].flatMap((side) => Object.keys(side)));
    for (const side of sides) {
      const had = isRecord(side[key]);
      const inner = { ...record(side[key]) };
      for (const entry of entries)
        if (!own(key, entry))
          put(inner, entry, pick(b[entry], u[entry], c[entry]));
      if (had || Object.keys(inner).length) put(side, key, inner);
    }
  }
  return { user: sides[0] as Settings, cn: sides[1] as Settings };
}

const parse = (file: string): Settings | null | undefined => {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

// cn's records from before full sync listed only the plugins and marketplaces
// the user had. Start from cn's copy, so the user's own changes since win, and
// treat what cn added there (and a theme the user's file lacks) as cn's change.
function legacyBase(user: Settings, cn: Settings, had: unknown) {
  const base = shared(cn);
  for (const key of ["enabledPlugins", "extraKnownMarketplaces"]) {
    const userHad = isRecord(had) && Array.isArray(had[key]) ? had[key] : [];
    const entries = base[key];
    if (!isRecord(entries)) continue;
    for (const name of Object.keys(entries))
      if (!userHad.includes(name) && !(name in record(user[key])))
        delete entries[name];
  }
  if (!("theme" in user)) delete base.theme;
  return base;
}

// Syncs one settings file between the user's Claude folder and cn's profile,
// and returns the record for the next sync. With writeUser off, only cn's copy
// is written. A user file that cannot be read is left alone.
export function syncSettings(
  sharing: Sharing,
  name: string,
  previous: { base?: unknown; legacy?: unknown },
  { writeUser, warn }: { writeUser: boolean; warn: boolean },
): Settings | undefined {
  const userFile = path.join(sharing.source, name);
  const cnFile = path.join(sharing.directory, name);
  const userIn = parse(userFile);
  if (userIn === null) {
    if (warn)
      console.error(
        `cn: ${userFile} could not be read, so it was not synced with cn claude.`,
      );
    return undefined;
  }
  const user = userIn ?? {};
  const cnIn = parse(cnFile);
  let base: Settings;
  if (isRecord(previous.base)) base = previous.base;
  else if (cnIn) base = legacyBase(user, cnIn, previous.legacy);
  else base = shared(user);
  // No readable copy of cn's: nothing was changed there.
  const cn = cnIn ?? { ...base };
  const merged = mergeSettings(base, user, cn);
  if (writeUser && json(merged.user) !== json(user)) {
    if (userIn) backup(sharing, name, userFile);
    writeAtomic(userFile, json(merged.user), 0o600);
  }
  if (
    cnIn === undefined
      ? Object.keys(merged.cn).length
      : json(merged.cn) !== json(cnIn)
  )
    writeAtomic(cnFile, json(merged.cn), 0o600);
  return shared(writeUser ? merged.user : user);
}
