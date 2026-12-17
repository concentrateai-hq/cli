import {
  configurableTool,
  listConfigurableTools,
} from "../harnesses/configurable-tools.js";
import type {
  Environment,
  Harness,
  HarnessId,
  Model,
  Preferences,
  TerminalCapabilities,
} from "../types.js";
import {
  ensureModel,
  fetchCatalog,
  modelsFor,
  routingModels,
  routingModelId,
  probeHarness,
  validateKey,
} from "../catalog.js";
import {
  reconfigureTool,
  resetTool,
  codexProviderPresent,
  configureCodexProvider,
  toolConfigured,
  refreshConfiguredKey,
} from "../harnesses/tool-config.js";
import fs from "node:fs";
import path from "node:path";
import { CnError, EXIT } from "../errors.js";
import { errorMessage } from "../validation.js";
import { isApiKey, isCodexModel } from "../safe.js";
import { getHarness, listHarnesses } from "../harnesses/registry.js";
import { which } from "./launch.js";
import { ask, askHidden } from "./prompt.js";
import {
  configDir,
  deleteStoredKey,
  HARNESS_IDS,
  readPreferences,
  newestInTier,
  readBaa,
  writeBaa,
  readClaudeSync,
  writeClaudeSync,
  CLAUDE_SONNET,
  DEEPSEEK_FLASH,
  environmentKey,
  readStoredKey,
  readStoredKeyOrNull,
  resetState,
  resetTargets,
  resolveKey,
  writeKey,
  writePreferences,
} from "../config/settings.js";
import { readSession } from "../config/session.js";
import { focusIn, header } from "../ui/brand.js";
import { ledger, panel } from "../ui/layout.js";
import { modelItem, modelLegend, modelRight } from "../ui/models.js";
import { caps, pad, paint } from "../ui/term.js";
import { glyphs } from "../ui/theme.js";
import { interactive, password, select, spinner } from "../ui/widgets.js";
import { refreshConfiguredTools, updateNotice } from "./update.js";
import { version } from "../version.js";

// ---- helpers shared by commands -------------------------------------------------

// Runs `work` under a spinner and prints one ledger line when it succeeds.
async function step<T>(
  running: string,
  label: string,
  work: () => Promise<T>,
  done: string | ((value: T) => string),
) {
  const spin = spinner(running);
  try {
    const result = await work();
    spin.succeed(
      ledger("ok", label, typeof done === "function" ? done(result) : done),
    );
    return result;
  } catch (error) {
    spin.stop();
    throw error;
  }
}

function matches(models: Model[], query: string) {
  const needle = query.toLowerCase();
  return models.filter(
    (m) =>
      m.id.toLowerCase().includes(needle) ||
      m.name.toLowerCase().includes(needle),
  );
}

// Plain numbered prompt: used when stdin or stdout is not a terminal.
async function promptModelPlain(
  harnessId: HarnessId,
  current: string,
  catalog: Model[],
) {
  current = routingModelId(catalog, current);
  const available = modelsFor(harnessId, catalog);
  const byId = new Map(available.map((m) => [m.id, m]));
  const suggestions = [
    ...new Set(
      [
        current,
        newestInTier(CLAUDE_SONNET, catalog),
        newestInTier(DEEPSEEK_FLASH, catalog),
        ...available.map((m) => m.id),
      ].filter((id) => id === current || byId.has(id ?? "")),
    ),
  ].slice(0, 5);
  console.log(`\n${getHarness(harnessId).label} default model`);
  suggestions.forEach((id, index) =>
    console.log(`  ${index + 1}) ${id}${index === 0 ? " (current)" : ""}`),
  );
  console.log("Type a model ID or ?search to browse the catalog.");
  for (;;) {
    const answer = await ask(`Select [Enter keeps ${current}]: `);
    if (!answer) return null;
    if (/^\d+$/.test(answer)) {
      const picked = suggestions[Number(answer) - 1];
      if (picked) return picked;
      console.log("Enter a listed number, model ID, or ?search.");
      continue;
    }
    if (answer.startsWith("?")) {
      const found = matches(available, answer.slice(1).trim());
      for (const item of found.slice(0, 20))
        console.log(`  ${item.id} - ${item.name}`);
      console.log(
        `${found.length} matches${found.length > 20 ? " (showing 20)" : ""}`,
      );
      continue;
    }
    if (available.length && !byId.has(answer)) {
      console.log("That ID is not in this tool's catalog; it may still work.");
    }
    return routingModelId(catalog, answer);
  }
}

async function chooseModel(
  harnessId: HarnessId,
  current: string,
  catalog: Model[],
): Promise<string | null> {
  if (!interactive()) return promptModelPlain(harnessId, current, catalog);
  const c = caps();
  current = routingModelId(catalog, current);
  const candidates = modelsFor(harnessId, catalog);
  const available = ensureModel(candidates, current);
  const result = await select({
    title: `${getHarness(harnessId).label}  ${paint("mute", "default model", {}, c)}`,
    items: available.map((model) => modelItem(model, c)),
    initial: current,
    filterable: true,
    allowCustom: true,
    rows: 9,
    legend: modelLegend(c),
    hints: [
      ["↑↓", "move"],
      ["↵", "choose"],
      ["type", "filter"],
      ["esc", `keep ${current}`],
    ],
  });
  // Cancelling keeps the current default and changes nothing.
  if (result.cancel) return null;
  return routingModelId(catalog, result.value);
}

async function promptKey(existing: string | null, inherited: string | null) {
  const fallback = existing || inherited;
  const placeholder = existing
    ? "Enter keeps the saved key"
    : inherited
      ? "Enter saves CONCENTRATE_API_KEY"
      : "paste your key";
  const entered = interactive()
    ? await password({ label: "API key", placeholder })
    : await askHidden("Concentrate AI key (hidden): ");
  const key = entered || fallback;
  if (!key) throw new CnError("API key is required");
  if (!isApiKey(key))
    throw new CnError(
      "That doesn't look like an API key: it has spaces or control characters.",
    );
  return key;
}

const CODEX_PROVIDER_DECLINED = "codex-provider-declined";

// Conversations started by `cn codex` can only be reopened by plain `codex resume`
// if Codex knows the Concentrate provider. Asked once; only adds that provider.
export async function offerCodexResume(env: Environment) {
  const declined = path.join(configDir(env), CODEX_PROVIDER_DECLINED);
  if (
    !interactive(env) ||
    !readStoredKey(env) ||
    fs.existsSync(declined) ||
    toolConfigured("codex", env) ||
    codexProviderPresent(env)
  )
    return;
  const choice = await select(
    {
      title: "Open these conversations with plain codex too?",
      items: [
        {
          value: "yes",
          label: "Yes, add Concentrate to Codex",
          note: "Adds one provider to ~/.codex/config.toml. Your default model and login stay the same. Undo with cn reset codex.",
        },
        {
          value: "no",
          label: "No thanks",
          note: "Resume with cn codex resume instead. Won't ask again.",
        },
      ],
      hints: [
        ["↑↓", "move"],
        ["↵", "choose"],
        ["esc", "ask next time"],
      ],
    },
    env,
  );
  if (choice.cancel) return;
  if (choice.value === "no") {
    fs.mkdirSync(configDir(env), { recursive: true, mode: 0o700 });
    fs.writeFileSync(declined, "", { mode: 0o600 });
    return;
  }
  const file = configureCodexProvider(env);
  console.log(
    ledger(
      "ok",
      "codex",
      `Concentrate added to ${file}. Quit Codex apps and reopen to see it.`,
    ),
  );
}

export function maskKey(key: string) {
  const tail = key.length >= 12 ? key.slice(-4) : "";
  return "•".repeat(8) + tail;
}

// Offers a key that is already around instead of asking for it again. A key
// found only in the environment is used in place and not copied to disk.
async function chooseKey(env: Environment) {
  const stored = readStoredKeyOrNull(env);
  const fromEnv = environmentKey(env);
  const found = stored || fromEnv;
  if (interactive(env) && found) {
    const c = caps();
    const choice = await select({
      title: `Found a Concentrate AI key ${paint("mute", stored ? "saved by cn" : "in your environment", {}, c)}`,
      items: [
        {
          value: "use",
          label: "Use this key",
          note: maskKey(found),
          tone: "focus",
        },
        { value: "new", label: "Paste a different key" },
      ],
      hints: [
        ["↑↓", "move"],
        ["↵", "choose"],
        ["esc", "cancel"],
      ],
    });
    if (choice.cancel) throw new CnError("Cancelled", 130);
    if (choice.value === "use") return { key: found, persist: Boolean(stored) };
    return { key: await promptKey(null, null), persist: true };
  }
  const key = await promptKey(stored, fromEnv);
  return { key, persist: key !== fromEnv || Boolean(stored) };
}

// ---- commands ---------------------------------------------------------------------

export async function runSetup(
  { verify = true, showHeader = true, models: customize = false } = {},
  env: Environment = process.env,
) {
  const c = caps();
  if (showHeader && interactive(env)) {
    await focusIn(c);
    console.log(header(version(), {}, c).join("\n") + "\n");
  } else if (showHeader) {
    console.log("Concentrate AI setup\n");
  }
  const { key, persist } = await chooseKey(env);
  if (verify) {
    await step("checking the key", "key", () => validateKey(key), "verified");
  } else {
    console.log(ledger("warn", "key", "saved without a live check", c));
  }
  await askBaaOnce(env);
  const models = readPreferences(env);
  if (customize) {
    let catalog: Model[] = [];
    try {
      const result = await step(
        "fetching the catalog",
        "catalog",
        () => fetchCatalog({ env }),
        (r) =>
          `${r.models.length} models ${paint("mute", `(${r.source})`, {}, c)}`,
      );
      catalog = result.models;
    } catch {
      console.log(
        ledger(
          "warn",
          "catalog",
          "unavailable; you can still type model IDs",
          c,
        ),
      );
    }
    const chosen: Partial<Preferences> = {};
    for (const id of HARNESS_IDS) {
      const pick = await chooseModel(id, models[id], catalog);
      if (pick !== null) chosen[id] = pick;
      console.log(
        ledger("ok", getHarness(id as HarnessId).label, pick ?? models[id], c),
      );
    }
    writePreferences(chosen, env);
  }
  if (persist) {
    writeKey(key, env);
    refreshConfiguredKey(env);
  }
  const g = glyphs(c);
  console.log();
  for (const line of panel(
    "ready",
    [
      ...HARNESS_IDS.map(
        (id) =>
          `${paint("focus", g.info, {}, c)} ${pad(`cn ${id}`, 9)} ${paint("mute", models[id], {}, c)}`,
      ),
      "",
      paint("mute", "change a default: cn model <tool>", {}, c),
    ],
    c,
  ))
    console.log(line);
  return 0;
}

export async function runKey(
  { verify = true } = {},
  env: Environment = process.env,
) {
  const key = await promptKey(readStoredKeyOrNull(env), environmentKey(env));
  if (verify)
    await step("checking the key", "key", () => validateKey(key), "verified");
  writeKey(key, env);
  refreshConfiguredKey(env);
  console.log(
    ledger(
      verify ? "ok" : "warn",
      "saved",
      verify ? "key stored" : "key stored without a live check",
    ),
  );
  await askBaaOnce(env);
  return 0;
}

// Asked once, the first time cn has a key; cn baa or Settings changes it later.
export async function askBaaOnce(env: Environment = process.env) {
  if (readBaa(env) === null) await askBaa(env);
}

export async function askBaa(env: Environment = process.env) {
  if (!interactive(env)) return;
  const choice = await select({
    title: "Does your organization have a BAA with Concentrate AI?",
    initial: readBaa(env) ? "yes" : "no",
    items: [
      { value: "no", label: "No", note: "Show every model" },
      { value: "yes", label: "Yes", note: "Show only BAA-covered models" },
    ],
    hints: [
      ["↑↓", "move"],
      ["↵", "choose"],
      ["esc", "keep current"],
    ],
  });
  // Esc on the first ask counts as No, so it is still asked only once.
  if (choice.cancel) {
    if (readBaa(env) === null) writeBaa(false, env);
    return;
  }
  await setBaa(choice.value === "yes", env);
}

async function setBaa(baa: boolean, env: Environment) {
  const changed = baa !== Boolean(readBaa(env));
  writeBaa(baa, env);
  console.log(
    ledger(
      "ok",
      "BAA",
      baa
        ? "on, only BAA-covered models are shown"
        : "off, every model is shown",
    ),
  );
  if (changed) await refreshConfiguredTools(env);
}

/** cn baa [on|off]: show or change whether only BAA-covered models are shown. */
export async function runBaa(
  { value }: { value?: string },
  env: Environment = process.env,
) {
  if (value === "on" || value === "off") {
    await setBaa(value === "on", env);
    return 0;
  }
  if (value !== undefined) throw new CnError("Use cn baa on or cn baa off.", 2);
  if (interactive(env)) await askBaa(env);
  else console.log(ledger("info", "BAA", readBaa(env) ? "on" : "off"));
  return 0;
}

const claudeSyncNote = (on: boolean) =>
  on
    ? "on, cn claude shares skills, plugins and other customizations with your Claude folder"
    : "off, cn claude keeps its own copy and adds new things from your Claude folder";

function setClaudeSync(on: boolean, env: Environment) {
  writeClaudeSync(on, env);
  console.log(ledger("ok", "Claude sync", claudeSyncNote(on)));
  console.log(ledger("info", "applies", "the next time cn claude starts"));
}

export async function askClaudeSync(env: Environment = process.env) {
  if (!interactive(env)) return;
  const choice = await select({
    title: "Share customizations between cn claude and your Claude folder?",
    initial: readClaudeSync(env) ? "on" : "off",
    items: [
      {
        value: "on",
        label: "On",
        note: "Skills, plugins and CLAUDE.md are the same in both",
      },
      {
        value: "off",
        label: "Off",
        note: "cn claude keeps its own copy and its own changes",
      },
    ],
    hints: [
      ["↑↓", "move"],
      ["↵", "choose"],
      ["esc", "keep current"],
    ],
  });
  if (!choice.cancel) setClaudeSync(choice.value === "on", env);
}

/** cn claude-sync [on|off]: show or change whether cn claude shares customizations. */
export async function runClaudeSync(
  { value }: { value?: string },
  env: Environment = process.env,
) {
  if (value === "on" || value === "off") {
    setClaudeSync(value === "on", env);
    return 0;
  }
  if (value !== undefined)
    throw new CnError("Use cn claude-sync on or cn claude-sync off.", 2);
  if (interactive(env)) await askClaudeSync(env);
  else
    console.log(
      ledger("info", "Claude sync", readClaudeSync(env) ? "on" : "off"),
    );
  return 0;
}

export function runLogout(env: Environment = process.env) {
  // Removing the key comes first in importance: a tool that cannot be reset
  // (Cursor running, a damaged config) must not keep the saved key on disk.
  for (const id of [
    "opencode",
    "pi",
    "codex",
    "copilot-cli",
    "cursor",
    "copilot-app",
    "zed",
    "dsh",
  ] as const) {
    const label = configurableTool(id).label;
    try {
      if (!toolConfigured(id, env)) continue;
      const result = resetTool(id, env);
      for (const field of result.preserved)
        console.log(ledger("warn", "kept edit", field));
      console.log(
        ledger(
          "info",
          label,
          "saved integration reset to remove its native copy of the key",
        ),
      );
    } catch (error) {
      console.log(
        ledger(
          "warn",
          label,
          `could not be reset (${errorMessage(error)}); its copy of the key remains. Fix that, then run cn reset ${id}.`,
        ),
      );
    }
  }
  const signedIn = readSession(env) !== null;
  const hadKey = readStoredKeyOrNull(env) !== null;
  const removed = !deleteStoredKey(env)
    ? null
    : signedIn && hadKey
      ? "signed out, saved key removed"
      : signedIn
        ? "signed out"
        : "saved key removed";
  console.log(
    removed
      ? ledger("ok", "logout", removed)
      : ledger("mute", "logout", "no saved key found"),
  );
  if (env.CONCENTRATE_API_KEY) {
    console.log(
      ledger(
        "warn",
        "environment",
        "CONCENTRATE_API_KEY is still set and can still be used",
      ),
    );
  }
  return 0;
}

export async function runReset(
  { yes = false, sessions = false } = {},
  env: Environment = process.env,
) {
  const c = caps();
  const targets = resetTargets(env, { sessions });
  // A tool whose settings cannot be read is reported, not allowed to stop the reset.
  const configured = listConfigurableTools().filter((tool) => {
    try {
      return toolConfigured(tool.id, env);
    } catch (error) {
      console.log(
        ledger("warn", tool.label, `not checked: ${errorMessage(error)}`, c),
      );
      return false;
    }
  });
  if (!targets.length && !configured.length) {
    console.log(ledger("mute", "reset", "nothing saved, already fresh", c));
    return 0;
  }
  if (!yes) {
    if (!interactive(env))
      throw new CnError(
        "Reset removes your saved key and models and restores configured tools. Pass --yes to confirm.",
        2,
      );
    const names = targets.map((target) => target.split("/").pop()).join(", ");
    const choice = await select({
      title: `Reset cn?  ${paint("mute", names, {}, c)}`,
      items: [
        { value: "no", label: "Keep everything" },
        {
          value: "yes",
          label: "Reset",
          note: "restores configured tools, then removes cn’s key, models, and cache",
          tone: "bad",
        },
      ],
      hints: [
        ["↑↓", "move"],
        ["↵", "choose"],
        ["esc", "cancel"],
      ],
    });
    if (choice.cancel || choice.value !== "yes") {
      console.log(ledger("mute", "reset", "cancelled, nothing changed", c));
      return 0;
    }
  }
  for (const tool of configured) {
    const result = resetTool(tool.id, env);
    for (const field of result.preserved)
      console.log(ledger("warn", "kept edit", field));
    console.log(ledger("ok", tool.label, "saved integration reset"));
  }
  for (const target of resetState(env, { sessions })) {
    console.log(ledger("ok", "removed", target.split("/").pop(), c));
  }
  if (!sessions)
    console.log(
      ledger(
        "mute",
        "kept",
        "Pi sessions (use --sessions to remove them too)",
        c,
      ),
    );
  if (env.CONCENTRATE_API_KEY) {
    console.log(
      ledger(
        "warn",
        "environment",
        "CONCENTRATE_API_KEY is still set in your shell",
        c,
      ),
    );
  }
  console.log(`\n  ${paint("mute", "Run cn to set up again.", {}, c)}`);
  return 0;
}

export function showConfig(env: Environment = process.env) {
  const { key, source } = resolveKey(env);
  console.log(ledger("mute", "config", configDir(env)));
  console.log(ledger(key ? "ok" : "bad", "api key", source));
  console.log(ledger("info", "routing", "automatic"));
  console.log(
    ledger(
      "info",
      "BAA",
      readBaa(env) ? "on (BAA-covered models only)" : "off",
    ),
  );
  console.log(
    ledger("info", "Claude sync", readClaudeSync(env) ? "on" : "off"),
  );
  for (const [id, model] of Object.entries(readPreferences(env))) {
    console.log(
      ledger(
        "info",
        getHarness(id as HarnessId).label,
        `${model}${toolConfigured(id as HarnessId, env) ? " (configured permanently)" : ""}`,
      ),
    );
  }
  return 0;
}

// A typed model must be one the tool can use. Without a catalog (offline, no
// cache) the ID is saved as given; the picker still accepts custom IDs.
async function checkModelChoice(
  target: HarnessId,
  id: string,
  env: Environment,
) {
  if (target === "codex" && !isCodexModel(id))
    throw new CnError(
      `Codex supports GPT-5.6 and newer models through Concentrate for now. Run cn models codex to see them.`,
      EXIT.USAGE,
    );
  let catalog: Model[];
  try {
    catalog = (await fetchCatalog({ env })).models;
  } catch {
    return;
  }
  if (!catalog.length) return;
  const known = modelsFor(target, catalog).some(
    (m) => m.id === id || m.variants?.some((v) => v.id === id),
  );
  if (known) return;
  const which = readBaa(env) ? "BAA-covered model" : "model";
  throw new CnError(
    `No ${which} named ${id} for ${getHarness(target).label}. Run cn models ${target} to see the list.`,
    EXIT.USAGE,
  );
}

export async function runModel(
  { target, modelId }: { target?: HarnessId; modelId?: string },
  env: Environment = process.env,
) {
  if (!target) return showConfig(env);
  let pick = modelId;
  if (pick) await checkModelChoice(target, pick, env);
  else {
    let catalog: Model[] = [];
    try {
      catalog = (await fetchCatalog({ env })).models;
    } catch {
      // continue with an empty catalog; the user can still type an ID
    }
    const current = readPreferences(env)[target];
    const chosen = await chooseModel(target, current, catalog);
    if (chosen === null) {
      console.log(ledger("mute", getHarness(target).label, `kept ${current}`));
      return 0;
    }
    pick = chosen;
  }
  writePreferences({ [target]: pick }, env);
  if (toolConfigured(target, env)) {
    try {
      await reconfigureTool(target, env);
    } catch {
      console.log(
        ledger(
          "warn",
          "native config",
          "default saved in cn; refresh this tool’s Configure action to update its native settings",
        ),
      );
    }
  }
  console.log(ledger("ok", getHarness(target).label, `default model ${pick}`));
  return 0;
}

export async function showModels(
  {
    target,
    search,
    refresh,
    limit,
  }: { target?: HarnessId; search?: string; refresh?: boolean; limit: number },
  env: Environment = process.env,
) {
  const { models, source } = await fetchCatalog({ refresh, env });
  let candidates = target ? modelsFor(target, models) : routingModels(models);
  if (search) candidates = matches(candidates, search);
  const c = caps();
  console.log(`${candidates.length} models (${source})`);
  const width = Math.max(
    0,
    ...candidates.slice(0, limit).map((m) => m.id.length),
  );
  for (const item of candidates.slice(0, limit)) {
    console.log(
      process.stdout.isTTY
        ? `${item.id.padEnd(width)}  ${modelRight(item, c)}  ${paint("mute", item.name, {}, c)}`
        : `${item.id}  ${item.name}`,
    );
  }
  if (candidates.length > limit)
    console.log(
      `Showing ${limit}. Use --search or --limit to narrow the list.`,
    );
  return 0;
}

// Read-only catalog browser used by the launcher.
export async function browseModels(env: Environment = process.env) {
  const c = caps();
  const { models } = await step(
    "fetching the catalog",
    "catalog",
    () => fetchCatalog({ env }),
    (r) => `${r.models.length} models`,
  );
  await select({
    title: `Catalog  ${paint("mute", "all models", {}, c)}`,
    items: routingModels(models).map((model) => modelItem(model, c)),
    filterable: true,
    rows: 10,
    legend: modelLegend(c),
    hints: [
      ["↑↓", "move"],
      ["type", "filter"],
      ["esc", "back"],
    ],
  });
}

function withVersion(
  executable: string,
  adapter: Harness,
  c: TerminalCapabilities,
) {
  const found = adapter.version?.(executable);
  return found ? `${executable}  ${paint("mute", found, {}, c)}` : executable;
}

export async function runDoctor(
  { target }: { target?: HarnessId } = {},
  env: Environment = process.env,
) {
  const { key, source } = resolveKey(env);
  const c = caps();
  console.log(ledger(key ? "ok" : "bad", "api key", source, c));
  const fromEnv = environmentKey(env);
  if (source === "stored" && fromEnv && fromEnv !== key)
    console.log(
      ledger(
        "warn",
        "api key",
        "CONCENTRATE_API_KEY in your shell differs from the saved key. cn uses the saved key.",
        c,
      ),
    );
  if (!target) {
    for (const adapter of listHarnesses()) {
      const found = which(adapter.binary, env.PATH);
      const setup = toolConfigured(adapter.id, env)
        ? ` ${paint("mute", "· configured permanently", {}, c)}`
        : "";
      console.log(
        found
          ? ledger(
              "ok",
              adapter.label,
              withVersion(found, adapter, c) + setup,
              c,
            )
          : `${ledger("bad", adapter.label, "not installed", c)}\n    ${paint("mute", adapter.installHint, {}, c)}`,
      );
    }
    const notice = await updateNotice(env);
    if (notice) console.log(ledger("warn", "cn", notice, c));
    console.log(
      `\n  ${paint("mute", "Run cn doctor <tool> for a live route check.", {}, c)}`,
    );
    return key ? 0 : 1;
  }
  const adapter = getHarness(target);
  const executable = which(adapter.binary, env.PATH);
  if (!executable) {
    console.log(
      `${ledger("bad", adapter.label, "not installed", c)}\n    ${paint("mute", adapter.installHint, {}, c)}`,
    );
    return 1;
  }
  console.log(
    ledger("ok", adapter.label, withVersion(executable, adapter, c), c),
  );
  if (!key) return 1;
  await step("checking the key", "key", () => validateKey(key), "valid");
  const model = readPreferences(env)[target];
  try {
    const { models, source: from } = await fetchCatalog({ env });
    const eligible = modelsFor(target, models);
    console.log(
      ledger(
        eligible.some((m) => m.id === model) ? "ok" : "warn",
        "catalog",
        `${eligible.length} eligible models ${paint("mute", `(${from})`, {}, c)}`,
        c,
      ),
    );
  } catch {
    console.log(ledger("warn", "catalog", "unavailable", c));
  }
  await step(
    `probing ${model}`,
    "route",
    () => probeHarness(target, model, key),
    `OK ${paint("mute", `(${model})`, {}, c)}`,
  );
  return 0;
}
