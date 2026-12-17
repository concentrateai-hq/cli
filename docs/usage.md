# Usage

Details for launching, resuming, configuring, and managing tools with `cn`.
For what is supported today, see the [README](../README.md).

## Launch a tool

```sh
cn                              # Open the interactive launcher
cn claude                       # Start Claude Code
cn codex                        # Start Codex
cn opencode                     # Start OpenCode
cn pi                           # Start Pi
cn copilot                      # Start GitHub Copilot CLI
```

Pass tool-specific arguments after `--`:

```sh
cn codex -- exec "Say hello"
cn opencode -- run "Say hello"
```

## Resume a conversation

Exit the agent, then run the resume command from the same project directory:

```sh
cn claude resume <session-id>
cn codex resume <session-id>
cn opencode --session <session-id>
cn pi resume <session-id-or-path>
cn copilot resume <session-id>
```

For Claude, Codex, and Pi, omit the ID to pick a conversation. For OpenCode,
select Resume and then OpenCode in the `cn` launcher to pick a saved session,
or use `cn opencode --session <id>` or `cn opencode --continue` for the latest.
You can also use `cn <tool> continue` for the most recent conversation.
A resumed conversation starts on the tool's cn default model (`cn model <tool>`), not
necessarily the model it last used. Use `cn <tool> --model <model-id> resume <session-id>`
to choose another one. For Codex, `continue` and the picker list interactive sessions
only; add `--include-non-interactive` to include scripted runs and subagent threads.

Use the same OS account and configuration directory that saved the session.
For Claude, `cn` keeps its own Claude profile in `claude-profile/` under its
configuration directory. With Claude sync on (the default), it shares your
Claude folder's plugins, skills, commands, agents, hooks, rules, output styles,
workflows, themes, `CLAUDE.md` and `keybindings.json`, so anything you install
or edit under `cn claude` is in your own Claude setup too. If a copy of
`CLAUDE.md` or `keybindings.json` saved under `cn claude` differs from yours,
the newer one is kept and the other is saved in `claude-profile-backups/`.
With Claude sync off, `cn claude` keeps its own copy: new things from your
Claude setup are added at each launch, and anything you add under `cn claude`
stays there. Where both have the same file, the newer one is kept; an older
`CLAUDE.md` or `keybindings.json` of `cn claude`'s is saved in
`claude-profile-backups/`. Nothing you change under `cn claude` reaches your own
setup. Turn it off with `cn claude-sync off` (or Claude sync in `cn settings`)
and back on with `cn claude-sync on`; the change applies the next time
`cn claude` starts. Turning it back on adds what `cn claude`'s copy has to your
Claude folder, keeping the newer `CLAUDE.md` and `keybindings.json` as above.
Sessions are shared either way.
With Claude sync on, your `settings.json` and `settings.local.json` also sync
both ways, when `cn claude` starts and when it exits: plugins you enable,
marketplaces, permissions, hooks, theme and other settings changed on either
side reach the other. If the same setting changed on both sides, yours from
plain `claude` wins. Your file is saved in `claude-profile-backups/` before
`cn claude` changes it, and one that cannot be read is left alone. The model
choice and `cn claude`'s own connection settings (API key helper, model list,
and `ANTHROPIC_*` and other routing variables in `env`) stay separate on each
side. With Claude sync off, changes in your settings reach `cn claude`, and
nothing is written back. Sign-ins and MCP server approvals made under
`cn claude` last between launches. Each launch also copies the MCP server
sign-ins you made in plain `claude` (servers such as Linear or Notion that sign
in with OAuth), so they don't ask you to sign in again. The copy goes one way,
and a sign-in that expires later in cn's profile is kept. Model changes inside
`cn claude` do not
change the default model in your ordinary Claude user settings. Claude itself
chooses how to restore a session's last model when you later resume it normally;
if it does not recognize that model, it falls back to its normal default.
When Claude exits normally, cn removes stale gateway request identifiers from
the session metadata so Claude's native cache diagnostics can skip them. The
conversation remains shared, and a private backup is saved in
`claude-session-backups/` under cn's configuration directory. Sessions open in
another Claude process are not changed.
When you're signed in with `cn login`, each launch of Claude Code, Codex,
OpenCode or Pi adds the remote MCP servers your organization manages. A server
you define yourself with the same name wins. If the list can't be fetched, cn uses the
last one it saved and says so; if your sign-in expired, run `cn login` again.
Codex's picker includes sessions started with other providers. Pi uses its normal
session directory and its own session picker; explicit `--session-dir` overrides
are respected. Older sessions created under cn's `pi-sessions/` directory remain
there and can be opened with `cn pi resume <full-session-file-path>`.
OpenCode v2 uses its model-switch API
to select Concentrate before opening the saved session. OpenCode v1 uses its
native model flag.

The first time you run `cn codex`, cn offers to add a Concentrate provider to
`~/.codex/config.toml` so plain `codex resume` can reopen conversations started
through `cn`. It adds only that provider: your default model and login are
unchanged, and `cn reset codex` removes it. If you decline, resume with
`cn codex resume <session-id>`.

Codex only resumes a conversation with the provider that started it. When
`cn codex resume` opens one started in plain `codex`, cn first moves it to
Concentrate and says so. Encrypted reasoning and compacted history from your
ChatGPT login can't be read through Concentrate, so cn removes them (a
compacted summary becomes a short note); the rest of the conversation is kept.
cn saves a backup first, and `cn reset codex` moves the conversation back.

`cn codex` starts Codex with `--no-daemon` (when your Codex supports it), so its
shared background server does not report a closed conversation as open elsewhere.
cn does not close other Codex sessions or change your login.

You can resume a locally saved conversation after reaching a subscription's
usage limit. New model requests use your Concentrate API key and API billing;
your subscription login stays saved. Resuming sends the conversation context
needed for the next request through Concentrate. This continues a session in
the same agent; it does not transfer conversations between different agents.
If you change models, choose one that supports the conversation's inputs and
has enough context capacity for its history.

## Models and providers

Concentrate automatically selects the provider for every tool. Model pickers
show one entry per model, without separate provider variants.

Until you choose a model with `cn model <tool>`, each tool starts on the newest
model in its tier: Claude Sonnet for Claude Code, GPT Terra for Codex, and
DeepSeek Flash for OpenCode and Pi.

Codex is limited to GPT-5.6 and newer models for now, defaulting to the newest
GPT Terra model. They load MCP and app tools on demand. A saved default for any
other model falls back to the newest GPT Terra model, and `cn codex --model <id>`
refuses any other model.

```sh
cn model claude                 # Change Claude Code's default model
cn models pi --search deepseek  # Search Pi-compatible models
cn models --refresh             # Refresh the model catalog
```

For custom models in Claude Code, cn updates context limits, output caps, and
supported reasoning effort as models change. This requires Claude Code 2.1.302+
with mods enabled. See [tool compatibility](docs/compatibility.md) for details.

`cn claude` sends tools such as WebSearch and MCP tools up front
(`ENABLE_TOOL_SEARCH=false`), so they keep working after `/model` switches to a
non-Claude model. It turns off Claude Code's attribution header
(`CLAUDE_CODE_ATTRIBUTION_HEADER=0`) so the prompt cache can be reused. Your own value
for any of these wins. With a non-Claude model, it turns off the advisor if you
pass `--advisor`. `--remote-control`, `--chrome` and
`--teleport` need a claude.ai subscription sign-in, so they do nothing through Concentrate, and
`--desktop` is refused. Background sessions (`--bg`) keep following model
switches after cn exits.

## Configure a tool permanently

To make a tool’s normal command use Concentrate, open `cn`, choose **Configure**,
then select the tool. **Reset** is available directly on the same home menu. You can also run:

```sh
cn configure claude
cn configure codex
cn configure opencode
cn configure pi
cn configure copilot-cli        # GitHub Copilot CLI (terminal)
cn configure cursor             # Cursor desktop; quit the app first
cn configure copilot-app        # GitHub Copilot app (desktop, macOS); quit the app first
cn configure zed                # Zed editor; no need to quit it
cn configure dsh                # DeepSeek Harness desktop app
```

`cn configure copilot` asks whether you mean GitHub Copilot CLI or the GitHub
Copilot app.

Save your key with `cn key` first. Configuration writes to the tool’s own settings;
it does not replace its executable or change your shell profile. Restart the tool
afterward. Codex, OpenCode, and Pi keep a private copy of your key in their own
settings, and so does GitHub Copilot CLI in `~/.copilot/providers.json`;
`cn key` updates it and `cn logout` removes it. Claude Code gets the key
from `cn` through a small helper.

The saved model list and prices are a snapshot. Run `cn refresh` to update every
configured tool at once, or Configure again for one tool. `cn update` refreshes
them too. A Codex setup that only added the Concentrate provider (for plain
`codex resume`) stays that way when refreshed.

For Cursor desktop, install and open Cursor once, then quit it before Configure or
Reset. Select models in Cursor afterward. Claude models are not added for now,
because Cursor reaches Concentrate only through Chat Completions, where Claude is
not cached yet. Cursor stores your Concentrate key and
sends requests through Cursor’s servers; Tab completions still use Cursor’s models.
Cursor setup requires `sqlite3` and `pgrep` (included with macOS). It configures the
desktop editor, not the Cursor CLI.

For the GitHub Copilot app, open it once, then quit it before Configure or Reset
(cn tells you if it is still open). cn adds a "Concentrate AI" provider; pick its
models in the app's model picker.
Setup requires `sqlite3` and `pgrep` (included with macOS).

For Zed, cn adds a "Concentrate" provider to Zed's settings and, if you have no
default agent model yet, makes Claude Sonnet the default. Zed reloads its
settings on its own. On macOS the key goes in the keychain; on Linux set
`CONCENTRATE_API_KEY` for Zed or enter the key in Zed's agent settings.

For DeepSeek Harness, open the app once so it creates its settings. cn adds
"Concentrate" and "Concentrate Claude" providers and saves your key in the
app's credentials file; quit and reopen the app, then pick a model under
Concentrate.

To restore the settings from before Configure:

```sh
cn reset claude                 # Or codex, opencode, pi, copilot-cli, cursor, copilot-app, zed, dsh
```

Reset preserves settings you edited afterward and reports what it kept. Shell
variables you set separately still apply. See [tool compatibility](docs/compatibility.md)
for differences between permanent configuration and a session launched through `cn`.

## Commands

| Command               | Description                                                     |
| --------------------- | --------------------------------------------------------------- |
| `cn settings`         | Open interactive settings                                       |
| `cn configure <tool>` | Save Concentrate in a tool’s native settings                    |
| `cn reset <tool>`     | Restore that tool’s previous settings                           |
| `cn setup`            | Set up your API key                                             |
| `cn config`           | Show key status, default models, and routing status             |
| `cn login`            | Sign in and save an API key (`--device`, `--new`, `--rotate`, `--name`, `--fresh`) |
| `cn key`              | Replace the saved API key                                       |
| `cn logout`           | Sign out and remove the saved API key                           |
| `cn doctor`           | Check tool installations and key status                         |
| `cn doctor <tool>`    | Test a tool's API route with a live request                     |
| `cn update`           | Update cn, then refresh configured tools (`--check` only looks) |
| `cn refresh`          | Refresh configured tools with the latest models and prices      |
| `cn reset`            | Restore configured tools and remove cn’s key, models, and cache |
| `cn --help`           | Show all commands and options                                   |

## Configuration

Settings and credentials are stored in `~/.config/concentrate-cli/`, or under
`$XDG_CONFIG_HOME/concentrate-cli` when set. Use `CN_CONFIG_HOME` to choose another
directory. Credential and settings files are restricted to your user.

Launching through `cn` applies session settings. Permanent configuration is a
separate action, with private restore records stored under `tool-setups/`. See [security](docs/security.md) for credential handling.
