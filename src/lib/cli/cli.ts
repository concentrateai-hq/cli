import {
  DESKTOP_APPS,
  isConfigurableTool,
  isDesktopApp,
} from "../harnesses/configurable-tools.js";
import type { Environment, HarnessId } from "../types.js";
import {
  askBaaOnce,
  offerCodexResume,
  runBaa,
  runClaudeSync,
  runDoctor,
  runKey,
  runLogout,
  runModel,
  runReset,
  runSetup,
  showConfig,
  showModels,
} from "./commands.js";
import { configureTool, resetTool } from "../harnesses/tool-config.js";
import { errorMessage } from "../validation.js";
import { CnError, EXIT } from "../errors.js";
import { isModelId } from "../safe.js";
import { getHarness, isHarness, listHarnesses } from "../harnesses/registry.js";
import { launch, which } from "./launch.js";
import { runLauncher, runSettings } from "./launcher.js";
import { closePrompts } from "./prompt.js";
import { needsSetup, readStoredKey } from "../config/settings.js";
import { ledger } from "../ui/layout.js";
import { interactive, select } from "../ui/widgets.js";
import { changesSince, readChangelog } from "../changelog.js";
import { offerUpdate, refreshConfiguredTools, runUpdate } from "./update.js";
import { version } from "../version.js";
import { runLogin } from "./login.js";

// `cn copilot` runs GitHub Copilot CLI; its tool id names it apart from the app.
const ALIASES: Record<string, HarnessId> = { copilot: "copilot-cli" };
const harnessName = (value: string): string => ALIASES[value] ?? value;
const launchName = (id: HarnessId) =>
  Object.keys(ALIASES).find((name) => ALIASES[name] === id) ?? id;

const HELP = `cn - Concentrate AI: one key for every coding agent (beta)

Usage:
  cn <tool> [--model <id>] [-- <tool args>]   Launch a tool through Concentrate AI
      tools: ${listHarnesses()
        .map((h) => launchName(h.id))
        .join(", ")}
  cn <tool> resume [<session-id>]             Resume a saved local conversation
  cn opencode --session <id>                  Resume an OpenCode conversation
  cn <tool> continue                          Continue the latest project conversation
  cn setup [--no-verify] [--models]           Save your API key (--models also picks defaults)
  cn configure <tool>                         Connect a coding tool to Concentrate
  cn reset <tool>                             Remove Concentrate setup from a coding tool
  cn configure cursor                         Connect Cursor desktop (quit Cursor first)
  cn configure copilot-cli                    Connect GitHub Copilot CLI (terminal)
  cn configure copilot-app                    Connect the GitHub Copilot app (desktop; quit it first)
  cn configure zed                            Connect the Zed editor's agent panel
  cn configure dsh                            Connect the DeepSeek Harness desktop app
  cn settings                                 Open interactive settings
  cn config                                   Show key status and default models
  cn login [--device] [--new|--rotate]        Sign in and save an API key (--name N, --fresh)
  cn key [--no-verify]                        Replace the saved API key
  cn logout                                   Sign out and remove the saved API key
  cn baa [on|off]                             Show only models covered by a BAA
  cn claude-sync [on|off]                     Share customizations between cn claude and ~/.claude
  cn reset [--yes] [--sessions]               Clear everything cn saved and start fresh
  cn model [<tool> [<model-id>]]              Show or change default models
  cn models [<tool>] [--search <text>] [--refresh] [--limit <n>]
  cn doctor [<tool>]                          Check installs, key, and API route
  cn update [--check] [--force]               Update cn and refresh configured tools
  cn refresh                                  Refresh configured tools with the latest models
  cn changelog [--since <version>]            Show what changed in each release
  cn --version
`;

function usageError(message: string) {
  return new CnError(`${message}\nRun cn --help for usage.`, EXIT.USAGE);
}

// GitHub Copilot is two tools: the CLI and the desktop app.
async function copilotTarget(
  operation: "configure" | "reset",
  env: Environment,
) {
  if (!interactive(env))
    throw usageError(
      `GitHub Copilot has two setups. Use cn ${operation} copilot-cli for GitHub Copilot CLI (terminal) or cn ${operation} copilot-app for the GitHub Copilot app (desktop).`,
    );
  const choice = await select(
    {
      title: "Which GitHub Copilot?",
      items: [
        {
          value: "copilot-cli",
          label: "copilot-cli",
          note: "GitHub Copilot CLI (terminal)",
        },
        {
          value: "copilot-app",
          label: "copilot-app",
          note: "GitHub Copilot app (desktop, macOS)",
        },
      ],
    },
    env,
  );
  if (choice.cancel) throw new CnError("Cancelled.", 130);
  return choice.value as "copilot-cli" | "copilot-app";
}

export function parseLaunchArgs(rest: string[]) {
  let model: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--") return { model, forwarded: rest.slice(i + 1) };
    if (arg === "--model" || arg.startsWith("--model=")) {
      model = arg === "--model" ? rest[(i += 1)] : arg.slice("--model=".length);
      if (!model) throw usageError("--model needs a model ID");
      if (!isModelId(model))
        throw usageError(
          `Not a valid model ID: ${JSON.stringify(model).slice(0, 80)}`,
        );
    } else {
      return { model, forwarded: rest.slice(i) };
    }
  }
  return { model, forwarded: [] };
}

export function parseHarnessLaunchArgs(target: HarnessId, rest: string[]) {
  const options = parseLaunchArgs(rest);
  // Explicit -- keeps every following argument in the tool's own syntax,
  // including a literal prompt such as "resume" or "continue".
  const separator = rest.indexOf("--");
  const forwardedStart = rest.length - options.forwarded.length;
  if (separator !== -1 && separator < forwardedStart) return options;
  const [command, ...forwarded] = options.forwarded;
  if (command !== "resume" && command !== "continue") return options;
  if (target === "claude")
    return { ...options, forwarded: [`--${command}`, ...forwarded] };
  if (target === "codex")
    return {
      ...options,
      forwarded:
        command === "continue"
          ? ["resume", "--last", ...forwarded]
          : options.forwarded,
    };
  if (command === "continue")
    return { ...options, forwarded: ["--continue", ...forwarded] };
  const [id, ...restArgs] = forwarded;
  if (target === "copilot-cli")
    return {
      ...options,
      forwarded:
        id && !id.startsWith("-")
          ? [`--resume=${id}`, ...restArgs]
          : ["--resume", ...forwarded],
    };
  if (id && !id.startsWith("-"))
    return { ...options, forwarded: ["--session", id, ...restArgs] };
  if (target === "opencode")
    throw usageError("OpenCode uses --session <id> or --continue to resume.");
  return {
    ...options,
    forwarded: ["--resume", ...forwarded],
  };
}

export function parseFlags(
  rest: string[],
  {
    booleans = [],
    values = [],
  }: { booleans?: string[]; values?: string[] } = {},
) {
  const flags: Record<string, string | boolean | undefined> = {};
  const positionals = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (booleans.includes(name)) {
      flags[name] = true;
    } else if (values.includes(name)) {
      if (i + 1 >= rest.length) throw usageError(`--${name} needs a value`);
      flags[name] = rest[(i += 1)];
    } else {
      throw usageError(`Unknown option: ${arg}`);
    }
  }
  return { flags, positionals };
}

function toolArg(value: string | undefined): HarnessId | undefined {
  if (value !== undefined) value = harnessName(value);
  if (value !== undefined && !isHarness(value)) {
    throw usageError(
      `Unknown tool: ${value}. Choose one of: ${listHarnesses()
        .map((h) => launchName(h.id))
        .join(", ")}`,
    );
  }
  return value as HarnessId | undefined;
}

async function dispatch(argv: string[], env: Environment) {
  const [given, ...rest] = argv;
  const command = given === undefined ? given : harnessName(given);
  if (command === "--credential-helper") {
    if (rest.length !== 1)
      throw usageError("Invalid credential helper invocation");
    const key = readStoredKey({ ...env, CN_CONFIG_HOME: rest[0] });
    if (!key) throw new CnError("No saved Concentrate key. Run cn key.");
    process.stdout.write(key + "\n");
    return 0;
  }
  if (!command && interactive(env)) {
    if (await offerUpdate(env)) return 0;
    if (!needsSetup(env)) await askBaaOnce(env);
    return runLauncher(env);
  }
  if (
    !command ||
    command === "help" ||
    command === "--help" ||
    command === "-h"
  ) {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(version());
    return 0;
  }
  if (isHarness(command)) {
    if (await offerUpdate(env)) return 0;
    const adapter = getHarness(command);
    // A missing tool is reported by launch() without making anyone set up first.
    if (
      interactive(env) &&
      needsSetup(env) &&
      which(adapter.binary, env.PATH)
    ) {
      console.log(
        ledger("warn", "setup", "no API key yet, let's set one up\n"),
      );
      await runSetup({}, env);
      console.log();
    }
    if (!needsSetup(env)) await askBaaOnce(env);
    if (command === "codex" && which(adapter.binary, env.PATH))
      await offerCodexResume(env);
    return launch(command, parseHarnessLaunchArgs(command, rest), env);
  }

  switch (command) {
    case "configure": {
      const { positionals } = parseFlags(rest);
      const target =
        positionals[0] === "copilot" && positionals.length === 1
          ? await copilotTarget("configure", env)
          : positionals[0];
      if (!target || !isConfigurableTool(target) || positionals.length !== 1)
        throw usageError("Choose one tool: cn configure <tool>");
      const file = await configureTool(target, env);
      console.log(
        isDesktopApp(target)
          ? ledger("ok", target, DESKTOP_APPS[target].done)
          : `Configured ${target}. Restart the tool to use Concentrate. Configuration: ${file}`,
      );
      return 0;
    }
    case "setup": {
      const { flags } = parseFlags(rest, { booleans: ["no-verify", "models"] });
      return runSetup(
        { verify: !flags["no-verify"], models: Boolean(flags.models) },
        env,
      );
    }
    case "login": {
      const { flags } = parseFlags(rest, {
        booleans: ["device", "fresh", "new", "rotate"],
        values: ["name"],
      });
      return runLogin(
        {
          device: Boolean(flags.device),
          fresh: Boolean(flags.fresh),
          new: Boolean(flags.new),
          rotate: Boolean(flags.rotate),
          name: typeof flags.name === "string" ? flags.name : undefined,
        },
        env,
      );
    }
    case "key":
      return runKey(
        {
          verify: !parseFlags(rest, { booleans: ["no-verify"] }).flags[
            "no-verify"
          ],
        },
        env,
      );
    case "settings":
      return interactive(env) ? runSettings(env) : showConfig(env);
    case "config":
      return showConfig(env);
    case "reset": {
      const { flags, positionals } = parseFlags(rest, {
        booleans: ["yes", "sessions"],
      });
      if (positionals.length) {
        const target =
          positionals[0] === "copilot" &&
          positionals.length === 1 &&
          !flags.sessions
            ? await copilotTarget("reset", env)
            : positionals[0];
        if (
          !target ||
          !isConfigurableTool(target) ||
          positionals.length !== 1 ||
          flags.sessions
        )
          throw usageError(
            "Use cn reset <tool> to remove its Concentrate setup.",
          );
        const result = resetTool(target, env);
        console.log(
          result.reset && isDesktopApp(target)
            ? ledger("ok", target, DESKTOP_APPS[target].reset)
            : result.reset
              ? `Concentrate setup removed from ${target}. Restart the tool. Connections set separately in your shell still apply.`
              : `${target} has no Concentrate setup added by cn to remove.`,
        );
        for (const field of result.preserved)
          console.log(`Kept your edit: ${field}`);
        return 0;
      }
      return runReset(
        { yes: Boolean(flags.yes), sessions: Boolean(flags.sessions) },
        env,
      );
    }
    case "baa": {
      const { positionals } = parseFlags(rest);
      if (positionals.length > 1) throw usageError("Use cn baa [on|off]");
      return runBaa({ value: positionals[0] }, env);
    }
    case "claude-sync": {
      const { positionals } = parseFlags(rest);
      if (positionals.length > 1)
        throw usageError("Use cn claude-sync [on|off]");
      return runClaudeSync({ value: positionals[0] }, env);
    }
    case "logout":
      return runLogout(env);
    case "model": {
      const { positionals } = parseFlags(rest);
      return runModel(
        { target: toolArg(positionals[0]), modelId: positionals[1] },
        env,
      );
    }
    case "models": {
      const { flags, positionals } = parseFlags(rest, {
        booleans: ["refresh"],
        values: ["search", "limit"],
      });
      const limit = flags.limit === undefined ? 30 : Number(flags.limit);
      if (!Number.isInteger(limit) || limit < 1)
        throw usageError("--limit must be a positive number");
      return showModels(
        {
          target: toolArg(positionals[0]),
          search: typeof flags.search === "string" ? flags.search : undefined,
          refresh: Boolean(flags.refresh),
          limit,
        },
        env,
      );
    }
    case "update": {
      const { flags } = parseFlags(rest, { booleans: ["check", "force"] });
      return runUpdate(
        { check: Boolean(flags.check), force: Boolean(flags.force) },
        env,
      );
    }
    case "changelog": {
      const { flags } = parseFlags(rest, { values: ["since"] });
      const text = readChangelog();
      if (!text) throw new CnError("This build has no changelog.");
      const since = typeof flags.since === "string" ? flags.since : undefined;
      const notes = changesSince(text, since);
      console.log(notes || `Nothing new since ${since}.`);
      return 0;
    }
    case "refresh":
      return refreshConfiguredTools(env);
    case "doctor":
      return runDoctor(
        { target: toolArg(parseFlags(rest).positionals[0]) },
        env,
      );
    default:
      throw usageError(`Unknown command: ${command}`);
  }
}

export async function main(
  argv = process.argv.slice(2),
  env: Environment = process.env,
) {
  try {
    return await dispatch(argv, env);
  } catch (error) {
    if (error instanceof CnError) {
      if (error.exitCode !== 130) console.error(errorMessage(error));
      return error.exitCode;
    }
    console.error(`cn: unexpected error: ${errorMessage(error)}`);
    if (env.CN_DEBUG && error instanceof Error) console.error(error.stack);
    return EXIT.FAILURE;
  } finally {
    closePrompts();
  }
}
