# Concentrate CLI

> **Beta.** `cn` is under active development. Expect rough edges, and please
> report anything that doesn't work. Codex currently supports GPT-5.6 and newer
> models.

Use one Concentrate API key with your favorite coding tools. `cn` launches them
through Concentrate so your model access and usage stay in one place, and you
can switch models without switching tools.

Works on **macOS and Linux**. Requires **Node.js 22.13+**, a Concentrate API key,
and the coding tools you want to use installed on your `PATH`.

## Supported tools

| Tool                         | Support                                                   |
| ---------------------------- | --------------------------------------------------------- |
| Claude Code                  | Works                                                     |
| OpenCode                     | Works                                                     |
| Pi                           | Works                                                     |
| GitHub Copilot CLI           | Works. Run `cn copilot`.                                  |
| Codex                        | GPT-5.6 and newer models for now. More coming soon.       |
| Cursor (desktop)             | Work in progress. Set up with `cn configure cursor`.      |
| GitHub Copilot app (desktop) | Works (macOS). Set up with `cn configure copilot-app`.    |
| Zed                          | Works. Set up with `cn configure zed`.                    |
| DeepSeek Harness (desktop)   | Works. Set up with `cn configure dsh`.                    |

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/concentrateai-hq/cli/main/install.sh | bash
cn
```

The installer checks a SHA-256 checksum and puts `cn` in `~/.local/bin`. Prefer
to build it yourself? Clone this repository, then run `./install.sh`.

## Updating

When a new version of `cn` is out, `cn` asks once when you start it, with
**Update now**, **Remind me tomorrow**, or **Skip this version**. You can also
update any time:

```sh
cn update           # Update cn, then refresh the tools you configured
cn update --check   # Only check for a newer version
```

New models don't need an update. They come from the live Concentrate catalog and
show up in `cn <tool>` within an hour. Tools you set up with `cn configure` keep a
copy of the model list, so run `cn refresh` (or `cn update`) to bring them up to
date. Set `CN_NO_UPDATE_CHECK=1` to turn off the update prompt.

## Get started

```sh
cn                    # Open the launcher and set up your API key
cn login              # Or sign in with your browser and get a key
cn claude             # Start Claude Code through Concentrate
cn codex              # Or: cn opencode, cn pi
cn model claude       # Pick a default model for a tool
cn configure <tool>   # Make the tool's normal command use Concentrate
cn reset <tool>       # Switch a tool back
cn doctor             # Check that everything is set up
cn --help             # See all commands
```

You can also use an existing `CONCENTRATE_API_KEY` environment variable.

## Billing and usage

Requests made through `cn` use your Concentrate API key and are billed at API
rates. Your own subscription logins for these tools stay saved and are not used
while you run through `cn`.

## Claude Code

- Use Claude models or any other model Concentrate offers for Claude Code.
- **Auto mode safety checks:** with Claude models, the classifier requests that
  check actions in auto mode are free. With other models, those checks run on the
  model you are using and are charged for that model. Set
  `CLAUDE_CODE_AUTO_MODE_MODEL` to use a different model for them.
- Context window, output limits, and reasoning effort follow the model you pick,
  including when you switch models during a session. This needs Claude Code
  2.1.287 or newer.
- Your default model and connection settings are not changed by `cn claude`,
  even if you switch models inside the session.
- Skills, plugins, settings, `CLAUDE.md` and other customizations are shared
  with your Claude folder, so what you add under `cn claude` is there in plain
  `claude` too. `cn claude-sync off` gives `cn claude` its own copy instead: new things
  from your Claude setup are added, and what you add under `cn claude` stays
  there.
- Claude.ai connectors belong to a subscription login, so they are turned off
  while you run through `cn`.
- Claude Code's cost estimates (`/cost`, the status line) use its own price list,
  so they can be wrong for non-Claude models. Your Concentrate dashboard has the
  actual charges.

## Codex

- Works with GPT-5.6 and newer models for now. More models are coming soon.
- The default model is the newest GPT Terra model. Pick another with `cn model codex`.
- Conversations you start with `cn codex` can be reopened with plain `codex resume`.
  `cn` offers to set that up the first time you run it. It doesn't change your
  default model or your Codex login.
- `cn codex` starts Codex without its shared background server, which avoids
  closed conversations showing up as "open elsewhere".

## OpenCode and Pi

- Both work with the models in the Concentrate catalog. OpenCode v1 and v2 are
  supported.
- Cost estimates in both tools use Concentrate's prices.
- `cn pi` keeps your Pi extensions, skills, and MCP configuration.
- `cn models <tool>` shows what each tool can use, and `--search` filters the list.

## Cursor desktop

Work in progress: expect changes.

- `cn configure cursor` sets up the Cursor desktop editor. If Cursor is open,
  cn asks you to quit it; reopen it afterward.
- Claude models are not added for now: Cursor can only use Chat Completions,
  where Claude isn't cached yet, so long chats would cost much more. Use
  `cn claude` for Claude models.
- Cursor stores your key and sends requests through Cursor's servers. Tab
  completions keep using Cursor's own models.
- This sets up the editor, not the Cursor command-line tool.

## GitHub Copilot CLI

GitHub Copilot CLI is the `copilot` command in your terminal. The GitHub Copilot
desktop app is set up separately (see below).

- `cn copilot` starts Copilot CLI on Concentrate. Pick another model with
  `cn copilot --model <id>` or `/model` inside Copilot. No GitHub sign-in or
  Copilot plan is needed for Concentrate models.
- Concentrate shows up as three providers in `/model`: `concentrate-claude`
  (Claude models), `concentrate-openai` (OpenAI models) and `concentrate`
  (everything else), so each model uses the API it's fastest and cached on.
- `cn copilot` adds Concentrate for that session only and keeps your key out of
  Copilot's files. Models you added to Copilot yourself are still listed.
- `cn configure copilot-cli` adds the same providers to
  `~/.copilot/providers.json` so plain `copilot` lists them too. Copilot keeps
  that key in the file; `cn key` updates it, and `cn reset copilot-cli` or
  `cn logout` removes cn's providers. Providers you added yourself are left
  alone.
- `cn copilot resume [<id>]` and `cn copilot continue` reopen saved sessions.

## GitHub Copilot app

The GitHub Copilot desktop app. macOS only for now.

- `cn configure copilot-app` adds a "Concentrate AI" provider with the Concentrate
  models that support tool calls to the GitHub Copilot desktop app. If the app is
  open, cn asks you to quit it. Reopen it afterward and pick a model under
  Concentrate AI.
- Claude models are cached. Other models use Chat Completions for now, so GPT
  can be a little slower on long tasks.
- The app keeps your key in its local settings database. `cn key` updates it,
  and `cn reset copilot-app` or `cn logout` removes the provider. Providers you added
  yourself are left alone.

## Zed

- `cn configure zed` adds a "Concentrate" provider with the Concentrate models
  that support tool calls to Zed's agent panel. Zed doesn't need to be closed;
  pick a model under Concentrate.
- On macOS, cn saves your key in the keychain, where Zed looks for it. On
  Linux, set `CONCENTRATE_API_KEY` for Zed or enter the key in Zed's agent
  settings.
- Zed asks for prompt caching on every model, so Claude chats are cached too.
- `cn key` updates the key, and `cn reset zed` or `cn logout` removes the
  provider. Your other settings, providers, and comments are left alone, and so
  is a default model you picked yourself.

## DeepSeek Harness

- `cn configure dsh` adds "Concentrate" and "Concentrate Claude" providers with
  the Concentrate models that support tool calls. Open DeepSeek Harness once
  first, then pick a model under Concentrate.
- Claude models use the Anthropic API under "Concentrate Claude", so their
  prompts are cached.
- cn saves your key in DeepSeek Harness's credentials file. `cn key` updates
  it, and `cn reset dsh` or `cn logout` removes the providers and the key.
  Providers you added yourself are left alone.

## Models

Concentrate chooses the provider for you, so each model appears once.

```sh
cn models                       # Browse the catalog
cn models pi --search deepseek  # Search models a tool can use
cn models --refresh             # Refresh the list
cn model claude                 # Change a tool's default model
```

## Resume a conversation

Run the resume command from the same project folder:

```sh
cn claude resume                # Pick from saved conversations
cn codex resume <session-id>
cn opencode --session <id>
cn pi resume
cn claude continue              # Continue the latest one
```

A resumed conversation starts on that tool's default model. Add `--model <id>` to
use another. You can resume a saved conversation after hitting a subscription's
usage limit; new requests then go through Concentrate at API rates. Choose a model
that fits the conversation's size. For a conversation started in plain `codex`,
cn first moves it to Concentrate; `cn reset codex` moves it back.

## Use a tool's normal command

`cn configure <tool>` saves Concentrate in the tool's own settings, so you can run
`claude`, `codex`, `opencode`, or `pi` directly. Restart the tool afterward.
`cn reset <tool>` puts your earlier settings back and keeps any changes you made
since. Save your key first with `cn key`.

- Codex, OpenCode, and Pi keep a copy of your key in their own settings, readable
  only by you. Claude Code gets it from `cn` when it starts.
- `cn key` updates those copies, and `cn logout` removes them.
- Run `cn refresh` to pick up new models and prices.
- Installing or updating `cn` refreshes your configured tools for you. If it
  reports a problem, fix it and run `cn refresh`.

## Your key and privacy

- Your key is stored in `~/.config/concentrate-cli/` with access limited to your
  user. Use `CN_CONFIG_HOME` to choose another folder.
- The key is never passed on the command line, where other programs could read it.
- If you use `cn configure`, Codex, OpenCode, and Pi also keep a private copy of
  the key in their own settings.
- `cn logout` removes the saved key and those copies. `cn reset` clears everything
  `cn` saved.

## Commands

| Command               | What it does                                    |
| --------------------- | ----------------------------------------------- |
| `cn`                  | Open the launcher                               |
| `cn <tool>`           | Start a tool through Concentrate                |
| `cn configure <tool>` | Use Concentrate in a tool's normal command      |
| `cn reset <tool>`     | Switch a tool back                              |
| `cn model [<tool>]`   | Show or change default models                   |
| `cn models [<tool>]`  | Browse available models                         |
| `cn login`            | Sign in and save an API key (`--fresh` signs in again) |
| `cn key`              | Replace your saved API key                      |
| `cn logout`           | Sign out and remove your saved API key          |
| `cn baa [on\|off]`    | Show only models covered by a BAA               |
| `cn claude-sync [on\|off]` | Share `cn claude` customizations with your Claude folder |
| `cn doctor [<tool>]`  | Check your setup, or test a tool's live route   |
| `cn update`           | Update cn and refresh configured tools          |
| `cn refresh`          | Refresh configured tools with the latest models |
| `cn settings`         | Open settings                                   |

## Help

- [Troubleshooting and known issues](ISSUES.md)
- [Usage guide](docs/usage.md): resuming, models, and configuration in detail
- [Tool compatibility](docs/compatibility.md) and [security](docs/security.md)
- [Development](docs/development.md) and [publishing a release](docs/releases.md)

## License

[MIT](LICENSE) © 2026 Concentrate AI, Inc.
