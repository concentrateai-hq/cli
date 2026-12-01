import {
  configurableTool,
  DESKTOP_APPS,
  isDesktopApp,
  listConfigurableTools,
} from "../harnesses/configurable-tools.js";
import type {
  ConfigurableToolId,
  DesktopAppId,
  Environment,
  HarnessId,
  MenuItem,
  TerminalCapabilities,
} from "../types.js";
import {
  askBaa,
  askBaaOnce,
  askClaudeSync,
  browseModels,
  runDoctor,
  runSetup,
  runModel,
  runKey,
  showConfig,
} from "./commands.js";
import { launch, which } from "./launch.js";
import { getHarness, listHarnesses } from "../harnesses/registry.js";
import { validateKey } from "../catalog.js";
import {
  needsSetup,
  readBaa,
  readClaudeSync,
  readPreferences,
  resolveKeyOrNull,
  writeKey,
} from "../config/settings.js";
import { caps, paint } from "../ui/term.js";
import { glyphs } from "../ui/theme.js";
import { keyEntry } from "../ui/onboarding.js";
import { select } from "../ui/widgets.js";
import {
  configureTool,
  refreshConfiguredKey,
  resetTool,
  toolConfiguredOrFalse,
} from "../harnesses/tool-config.js";
import { CnError } from "../errors.js";
import { errorMessage } from "../validation.js";
import { ledger } from "../ui/layout.js";
import { clearScreen, openScreen } from "../ui/screen.js";
import { chooseOpenCodeSession } from "../sessions.js";

const MANAGE: MenuItem[] = [
  {
    value: "configure",
    label: "configure",
    note: "Connect a coding tool to Concentrate",
    about:
      "Saves Concentrate connection and model settings so commands like claude use your Concentrate key. Stays enabled until you choose Reset.",
  },
  {
    value: "reset",
    label: "reset",
    note: "Remove Concentrate setup from a coding tool",
    about:
      "Removes the Concentrate setup added by cn from a coding tool. Keeps your other settings, chat history, and saved cn API key.",
  },
  {
    value: "settings",
    label: "settings",
    note: "Default models and API key",
    about:
      "Configure a tool permanently, reset its integration, choose default models, or replace your API key. Provider selection is automatic.",
  },
  {
    value: "models",
    label: "models",
    note: "Browse the live catalog",
    about: "Search every model by name, context window, and capability.",
  },
  {
    value: "doctor",
    label: "doctor",
    note: "Check installs, key, and routes",
    about: "Find which tools are installed and whether your key works.",
  },
];

// A quiet dot when a tool is ready; words only when something needs attention.
function toolStatus(
  installed: boolean,
  hasKey: boolean,
  c: TerminalCapabilities,
) {
  const g = glyphs(c);
  if (!installed) return paint("mute", `${g.off} not installed`, {}, c);
  if (!hasKey) return paint("focus", `${g.half} needs a key`, {}, c);
  return paint("ok", g.ok, {}, c);
}

export function menuItems(env: Environment, c = caps()) {
  const { key, source } = resolveKeyOrNull(env);
  const preferences = readPreferences(env);
  const tools = listHarnesses().map((adapter) => {
    const installed = Boolean(which(adapter.binary, env.PATH));
    return {
      value: `tool:${adapter.id}`,
      label: adapter.id,
      note: adapter.label,
      meta: preferences[adapter.id],
      right: toolStatus(installed, Boolean(key), c),
      ready: installed && Boolean(key),
      about: !installed
        ? adapter.installHint
        : `Launch ${adapter.label} with ${preferences[adapter.id]} through Concentrate for this session. Uses your Concentrate key. Your existing subscription and login stay saved. Choose Configure to use Concentrate for direct launches too.`,
    };
  });
  const ready = tools.filter((tool) => tool.ready).length;
  const g = glyphs(c);
  const keyLine = key
    ? `${paint("ok", g.ok, {}, c)} ${paint("mute", source === "stored" ? "key saved" : "key from environment", {}, c)}`
    : `${paint("focus", g.half, {}, c)} ${paint("mute", source === "invalid" ? "saved key needs replacing" : "no key yet", {}, c)}`;
  return {
    items: [
      { group: "launch" },
      ...tools,
      {
        value: "resume",
        label: "resume",
        note: "Continue a saved session",
        about:
          "Pick a saved session and continue it through Concentrate on the tool's default model. Requests are billed at API rates.",
      },
      { group: "desktop" },
      ...Object.values(DESKTOP_APPS).map((app) => ({
        value: `desktop:${app.id}`,
        label: app.id,
        note: app.label,
        meta: "Configure / Reset",
        about: `Connect ${app.label} to Concentrate or remove its setup. Open it normally afterward. Quit it before changing its configuration.`,
      })),
      { group: "manage" },
      ...MANAGE,
    ],
    initial: tools.find((tool) => tool.ready)?.value ?? tools[0].value,
    status: `${keyLine}   ${paint("mute", `${ready} of ${tools.length} CLIs ready`, {}, c)}`,
  };
}

// Each screen owns its navigation; command-line invocations still exit normally.
async function back(env: Environment) {
  await select(
    {
      fullscreen: false,
      items: [
        { value: "back", label: "Back", note: "Return to the previous menu" },
      ],
      hints: [["↵ / esc", "back"]],
    },
    env,
  );
}

async function action(
  work: () => unknown | Promise<unknown>,
  env: Environment,
) {
  clearScreen("Result");
  try {
    await work();
  } catch (error) {
    // A cancelled prompt (Esc or Ctrl+C) goes back to the menu it came from.
    if (error instanceof CnError && error.exitCode === 130) return;
    console.error(ledger("bad", "attention", errorMessage(error)));
  }
  console.log();
  await back(env);
}

type IntegrationAction = "configure" | "reset";

export async function integrateTool(
  operation: IntegrationAction,
  target: ConfigurableToolId,
  env: Environment,
) {
  const tool = configurableTool(target);
  if (operation === "configure") {
    const file = await configureTool(target, env);
    console.log(
      ledger(
        "ok",
        tool.label,
        isDesktopApp(target)
          ? DESKTOP_APPS[target].done
          : `Concentrate connected. Open the tool normally after restarting it. Settings file: ${file}`,
      ),
    );
  } else {
    const result = resetTool(target, env);
    console.log(
      ledger(
        result.reset ? "ok" : "mute",
        tool.label,
        result.reset
          ? isDesktopApp(target)
            ? DESKTOP_APPS[target].reset
            : "Concentrate setup removed. Restart the tool."
          : "No Concentrate setup added by cn to remove.",
      ),
    );
    for (const field of result.preserved)
      console.log(`Kept your edit: ${field}`);
    // Desktop apps never read the shell's environment.
    if (!isDesktopApp(target))
      console.log(
        "A Concentrate connection set separately in your shell can still apply.",
      );
  }
}

async function integrationPicker(
  operation: IntegrationAction,
  env: Environment,
) {
  let initial: string | undefined;
  for (;;) {
    const choice = await select(
      {
        title: operation === "configure" ? "Configure a tool" : "Reset a tool",
        initial,
        items: [
          ...listConfigurableTools().map((tool) => ({
            value: tool.id,
            label: tool.label,
            note: toolConfiguredOrFalse(tool.id, env)
              ? operation === "configure"
                ? "Configured · refresh saved settings"
                : "Remove this tool’s Concentrate setup"
              : operation === "configure"
                ? "Use Concentrate for direct launches"
                : "No Concentrate setup added by cn",
          })),
          { value: "back", label: "Back", note: "Return to home" },
        ],
        detail: (item) =>
          item.value === "back"
            ? ["Return to the home menu."]
            : item.value && isDesktopApp(item.value)
              ? [DESKTOP_APPS[item.value].notice]
              : [
                  operation === "configure"
                    ? "Saves Concentrate connection and model settings. The tool’s normal command will use your saved Concentrate key. Restart the tool afterward."
                    : "Removes the Concentrate setup added by cn from this tool. Keeps your other settings, chat history, and saved cn API key. Restart the tool afterward.",
                ],
      },
      env,
    );
    if (choice.cancel || choice.value === "back") return;
    initial = choice.value;
    await action(
      () => integrateTool(operation, choice.value as ConfigurableToolId, env),
      env,
    );
  }
}

async function toolSettings(
  target: ConfigurableToolId,
  env: Environment,
  backNote = "Return to Settings",
) {
  const tool = configurableTool(target);
  const desktop = isDesktopApp(target);
  let initial = desktop ? "configure" : "model";
  for (;;) {
    const configured = toolConfiguredOrFalse(target, env);
    const choice = await select(
      {
        title: `${tool.label} settings`,
        initial,
        items: [
          ...(desktop
            ? []
            : [
                {
                  value: "model",
                  label: "Default model",
                  note: readPreferences(env)[target],
                },
              ]),
          {
            value: "configure",
            label: "Configure permanently",
            note: configured
              ? "Configured · refresh saved settings"
              : `Save Concentrate in this tool’s config`,
          },
          {
            value: "reset",
            label: "Reset tool integration",
            note: configured
              ? "Remove this tool’s Concentrate setup"
              : "No Concentrate setup added by cn",
          },
          { value: "back", label: "Back", note: backNote },
        ],
        detail: (item) => [
          desktop
            ? DESKTOP_APPS[target].notice
            : item.value === "configure"
              ? `Saves Concentrate connection and model settings so this tool’s normal command uses your saved Concentrate key. Restart the tool afterward.`
              : item.value === "reset"
                ? "Removes the Concentrate setup added by cn. Keeps your other settings, chat history, and saved cn API key. Restart the tool afterward."
                : "The default model applies to Concentrate launches. Provider selection is automatic.",
        ],
      },
      env,
    );
    if (choice.cancel || choice.value === "back") return;
    initial = choice.value;
    await action(
      () =>
        choice.value === "model" && !desktop
          ? runModel({ target }, env)
          : integrateTool(choice.value as IntegrationAction, target, env),
      env,
    );
  }
}

export async function runSettings(env: Environment = process.env) {
  let initial = "";
  for (;;) {
    const preferences = readPreferences(env);
    const choice = await select(
      {
        title: "Settings",
        initial,
        items: [
          { group: "tools" },
          ...listConfigurableTools().map((tool) => ({
            value: tool.id,
            label: tool.label,
            note: `${isDesktopApp(tool.id) ? "Choose models inside the app" : preferences[tool.id]}${toolConfiguredOrFalse(tool.id, env) ? " · configured" : ""}`,
            about: isDesktopApp(tool.id)
              ? DESKTOP_APPS[tool.id].notice
              : `Choose a default model, connect this tool to Concentrate, or remove its Concentrate setup for ${tool.label}.`,
          })),
          { group: "account" },
          { value: "key", label: "API key", note: "Save or replace your key" },
          {
            value: "baa",
            label: "BAA models",
            note: readBaa(env)
              ? "On · BAA-covered models only"
              : "Off · every model",
            about:
              "Choose Yes if your organization has a BAA with Concentrate AI. Model lists then show only models covered by it.",
          },
          {
            value: "claude-sync",
            label: "Claude sync",
            note: readClaudeSync(env)
              ? "On · shared with your Claude folder"
              : "Off · cn claude keeps its own copy",
            about:
              "On: skills, plugins, CLAUDE.md and other customizations are shared between cn claude and your Claude folder. Off: cn claude keeps its own copy, adding new things from your Claude folder at each launch and keeping what you add under cn claude.",
          },
          {
            value: "config",
            label: "Configuration",
            note: "View saved defaults and key source",
          },
          { value: "back", label: "Back", note: "Return to home" },
        ],
        detail: (item) => [
          item.about ?? "Provider selection is automatic for every tool.",
        ],
        rows: 12,
      },
      env,
    );
    if (choice.cancel || choice.value === "back") return 0;
    initial = choice.value;
    if (!["key", "config", "baa", "claude-sync"].includes(choice.value)) {
      await toolSettings(choice.value as ConfigurableToolId, env);
      continue;
    }
    await action(() => {
      if (choice.value === "key") return runKey({}, env);
      if (choice.value === "baa") return askBaa(env);
      if (choice.value === "claude-sync") return askClaudeSync(env);
      return showConfig(env);
    }, env);
  }
}

async function doctor(env: Environment) {
  let initial = "back";
  for (;;) {
    const choice = await select(
      {
        title: "Doctor",
        status: menuItems(env).status,
        initial,
        items: [
          { value: "back", label: "Back", note: "Return to home" },
          {
            value: "recheck",
            label: "Recheck installs",
            note: "Check local tools and key status",
          },
          { group: "live route checks" },
          ...listHarnesses().map((tool) => ({
            value: tool.id,
            label: tool.label,
            note: which(tool.binary, env.PATH) || "Not installed",
            right: toolStatus(
              Boolean(which(tool.binary, env.PATH)),
              Boolean(resolveKeyOrNull(env).key),
              caps(env),
            ),
          })),
        ],
        detail: (item) => [
          item.value === "back" || item.value === "recheck"
            ? "Local checks do not send a model request."
            : "Sends a small test request using this tool's default model. API usage may be billed.",
        ],
        rows: 10,
      },
      env,
    );
    if (choice.cancel || choice.value === "back") return 0;
    initial = choice.value;
    await action(
      () =>
        runDoctor(
          choice.value === "recheck"
            ? {}
            : {
                target: choice.value as HarnessId,
              },
          env,
        ),
      env,
    );
  }
}

const RESUME_ARGS: Record<HarnessId, string[]> = {
  claude: ["--resume"],
  codex: ["resume"],
  opencode: ["--continue"],
  pi: ["--resume"],
  "copilot-cli": ["--resume"],
};

async function resumePicker(
  env: Environment,
  screen: ReturnType<typeof openScreen>,
) {
  const choice = await select(
    {
      title: "Resume a session",
      items: [
        ...listHarnesses().map((tool) => ({
          value: tool.id,
          label: tool.id,
          note: which(tool.binary, env.PATH)
            ? `Continue a saved ${tool.label} session`
            : "Not installed",
        })),
        { value: "back", label: "Back", note: "Return to home" },
      ],
    },
    env,
  );
  if (choice.cancel || choice.value === "back") return;
  const target = choice.value as HarnessId;
  const executable = which(getHarness(target).binary, env.PATH);
  if (!executable) return;
  let forwarded = RESUME_ARGS[target];
  if (target === "opencode") {
    const session = await chooseOpenCodeSession(executable, env);
    if (!session) return;
    forwarded = ["--session", session.id];
  }
  screen.suspend();
  let code;
  try {
    code = await launch(target, { forwarded }, env);
  } finally {
    screen.resume();
  }
  if (code)
    await action(
      () => console.log(ledger("warn", "tool exited", `Exit code ${code}`)),
      env,
    );
}

export async function runLauncher(env: Environment = process.env) {
  const screen = openScreen();
  try {
    return await launcher(env, screen);
  } catch (error) {
    if (error instanceof CnError && error.exitCode === 130) return 130;
    throw error;
  } finally {
    screen.close();
  }
}

async function launcher(
  env: Environment,
  screen: ReturnType<typeof openScreen>,
) {
  const c = caps(env);
  let initial: string | undefined;
  let firstRun = true;
  for (;;) {
    // No key yet: ask for it before showing a menu where nothing can start.
    // Esc skips it and opens the menu anyway.
    if (firstRun) {
      firstRun = false;
      if (needsSetup(env)) {
        try {
          const result = await keyEntry({ verify: validateKey }, env);
          if ("key" in result) {
            writeKey(result.key, env);
            refreshConfiguredKey(env);
            await askBaaOnce(env);
          }
        } catch (error) {
          clearScreen("Unable to continue");
          console.error(ledger("bad", "attention", errorMessage(error)));
          await back(env);
        }
      }
    }
    const menu = menuItems(env, c);
    const choice = await select(
      {
        title: "Workspace / Home",
        status: menu.status,
        items: menu.items,
        initial: initial ?? menu.initial,
        rows: 14,
        detail: (item) => [item.about ?? ""],
        hints: [
          ["↑↓", "move"],
          ["↵", "open"],
          ["esc / q", "quit"],
        ],
      },
      env,
    );
    if (choice.cancel) return 0;
    initial = choice.value;
    try {
      if (choice.value.startsWith("tool:")) {
        const target = choice.value.slice(5) as HarnessId;
        if (needsSetup(env) && which(getHarness(target).binary, env.PATH))
          await runSetup({ showHeader: false }, env);
        screen.suspend();
        let code;
        try {
          code = await launch(target, {}, env);
        } finally {
          screen.resume();
        }
        if (code)
          await action(
            () =>
              console.log(ledger("warn", "tool exited", `Exit code ${code}`)),
            env,
          );
      } else if (choice.value === "resume") await resumePicker(env, screen);
      else if (choice.value.startsWith("desktop:"))
        await toolSettings(
          choice.value.slice(8) as DesktopAppId,
          env,
          "Return to home",
        );
      else if (choice.value === "configure" || choice.value === "reset")
        await integrationPicker(choice.value, env);
      else if (choice.value === "settings") await runSettings(env);
      else if (choice.value === "models") await browseModels(env);
      else await doctor(env);
    } catch (error) {
      if (error instanceof CnError && error.exitCode === 130) continue;
      clearScreen("Unable to continue");
      console.error(ledger("bad", "attention", errorMessage(error)));
      await back(env);
    }
  }
}
