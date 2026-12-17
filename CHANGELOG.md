# Changelog

## 0.1.8 (2026-12-18)

- GitHub Copilot CLI's `/model` now offers the reasoning effort control for
  Concentrate models that support it, with each model's own levels.
- With Claude sync off, plugins and marketplaces installed in your Claude
  folder now update and install under `cn claude`.
- `cn configure dsh` connects the DeepSeek Harness desktop app to Concentrate
  with every model that supports tool calls. Claude models get their own
  "Concentrate Claude" provider on the Anthropic API, so they're cached.
  `cn key` updates the key, and `cn reset dsh` removes it.

## 0.1.7 (2026-12-02)

- On macOS, `cn update`, `cn refresh` and `cn key` no longer make the
  keychain ask for your login password when Zed is set up. cn now changes its
  Zed key only when the key changes, and leaves a key you saved in Zed alone.
- **`cn claude` needs Claude Code 2.1.302 or newer.** Older versions stop with
  an update hint; run `claude update`.
- `cn claude` no longer sets `ANTHROPIC_MODEL`, so `/model` stops warning that
  new sessions ignore the switch.
- `cn codex` offers GPT-5.6 and newer models for now. They load MCP and app
  tools on demand, so requests stay small and replies start sooner.
- `cn claude` copies the MCP server sign-ins you made in plain `claude`, so
  servers like Linear or Notion no longer ask you to sign in again. Your
  claude.ai login is never copied.
- `cn claude` shares skills, plugins, commands, agents, `CLAUDE.md` and other
  customizations with your Claude folder, so what you add under `cn claude` is
  in plain `claude` too. Settings sync both ways as well, so a plugin enabled
  under `cn claude` is enabled in plain `claude`; the model choice and
  `cn claude`'s connection settings stay separate. `cn claude-sync off` (or Claude sync in `cn settings`)
  gives `cn claude` its own copy instead: new things from your Claude folder are
  added at each launch, and what you add under `cn claude` stays there.
- GitHub Copilot CLI support. `cn copilot` starts Copilot CLI on Concentrate,
  and `cn configure copilot-cli` makes plain `copilot` list Concentrate models.
  Claude models use the Anthropic API there, so they're cached.
- The GitHub Copilot desktop app is now `cn configure copilot-app` and
  `cn reset copilot-app`, so it can't be mixed up with the CLI. Plain
  `cn configure copilot` asks which one you mean. Existing app setups keep
  working.
- `cn configure zed` connects Zed's agent panel to Concentrate with every
  model that supports tool calls, with prompt caching on (including Claude).
  On macOS the key is saved in the keychain for Zed. `cn reset zed` removes
  it.
- `cn copilot` remembers a model you switch to inside Copilot for next time,
  and resuming a session (`--continue`, `--resume`) keeps that session's model.
- `cn claude` keeps WebSearch and MCP tools working with non-Claude models,
  including after a `/model` switch, and runs auto mode checks on the model
  you're using. It also handles `--advisor`, `--bg` and sign-in-only flags,
  and keeps the prompt cache reusable across requests.
- `cn codex resume` can continue a conversation started in plain `codex` (for
  example after reaching your ChatGPT usage limit). cn moves it to Concentrate
  first, removing encrypted reasoning that only your ChatGPT login can read,
  and keeps a backup. `cn reset codex` moves it back.

## 0.1.6 (2026-11-22)

- `cn login` signs you in with your browser (or a device code over SSH), lets
  you pick your personal account, an organization, or one of its teams, and
  saves an API key there: the key this computer already has there, or a new
  one. `--new` always creates another key, `--rotate` replaces the saved key's
  secret in place, and `--name` names a new key. `cn login` is rolling out
  gradually: where it isn't available yet, cn says so and asks you to paste a
  key instead.
- After you sign in, `cn login` remembers you and goes straight to choosing an
  account. `cn login --fresh` signs in again, and `cn logout` signs you out on
  this computer.
- MCP servers added inside `cn claude` (for example with `claude mcp add`) are
  kept between launches. Servers in your own Claude config still win a name
  clash, and one you remove there is removed under `cn claude` too.
- When you're signed in with `cn login`, MCP servers your organization manages
  are added to Claude Code, Codex, OpenCode and Pi at launch. Your own servers
  win a name clash. If they can't be fetched, cn uses the last ones it saved.

## 0.1.5 (2026-11-16)

- **Requires Node.js 22.13 or newer.** The installer, `cn update`, and `cn`
  itself stop with a clear message on older Node; install a current Node.js
  first.
- Install and update downloads now come from the `concentrateai-hq/cli`
  repository. Old links keep redirecting.
- Tools you haven't chosen a model for start on the newest model in their tier
  (Claude Sonnet, GPT Terra, DeepSeek Flash), so `cn claude` now defaults to
  Claude Sonnet 5.5. Choosing a model for one tool no longer pins the others.
- `cn claude` keeps MCP server sign-ins and approvals between launches.
- `cn baa` asks once whether your account has a BAA and, if so, shows only
  BAA-covered models.
- `cn configure copilot` sets up the GitHub Copilot desktop app (macOS) with a
  "Concentrate AI" provider. `cn reset copilot` removes it.
- `cn refresh` and `cn update` now refresh Cursor and Copilot too.
- Cursor setup leaves out Claude models for now, since Cursor can't cache them.
- Checking Cursor's settings no longer freezes `cn`, and setup works after
  Cursor is fully quit.
- `cn claude` shows Claude Code's welcome only on the first launch, even if
  you don't use Claude Code on its own.
- `cn claude` no longer shows Claude Code's notice about auto mode classifier
  billing, which doesn't apply through Concentrate.
- `cn model` refuses models the tool can't use, such as a non-OpenAI model for
  Codex or a misspelled model ID, instead of saving them.
- Shorter messages after configuring or resetting Cursor and Copilot, and
  `cn --help` lines up.

## 0.1.4 (2026-11-02)

- Pi and OpenCode cost estimates include cache-write prices for GPT-5.6,
  GPT-6, GPT-6.1, and Kimi K3 on Moonshot, which showed $0 before. Billing was
  not affected; the Concentrate dashboard shows actual charges.

## 0.1.3 (2026-11-02)

- **Auto mode checks run on your model.** In `cn claude`, non-Claude models now
  check auto mode actions with the model you picked, as GLM already did, instead
  of Claude Code's default Claude model. Claude models keep the free
  server-side checks. Set `CLAUDE_CODE_AUTO_MODE_MODEL` to choose another model.
- `cn pi` and `cn configure pi` need Pi 0.77 or newer and say so, instead of
  failing with 401 Invalid API key. Run `pi update self` to update.
- OpenCode 1.x now sees which models support tools. Models also list PDF input
  where supported and carry their release date.

## 0.1.2 (2026-11-01)

- **Full prompt caching for Claude in Pi and OpenCode.** Claude models now go
  through Concentrate's Messages endpoint, where the cache grows with the
  conversation. On the Responses endpoint the cache fell behind during long
  tool loops, so earlier tool results were billed again at the cache-write
  price. On a long agent task this raised the cache hit rate from about 82% to
  about 92%. Other models stay on Responses, where they already cache well.
- Pi and OpenCode cost estimates use each model's standard price. 0.1.1 took
  the first price listed, which for some models (such as Claude Opus 5.5) is
  the fast tier, so estimates showed double. Pi also gets the higher price for
  very long inputs where a model has one. Billing was never affected.
- `cn changelog` and the notes shown after `cn update` work in installed copies.

## 0.1.1 (2026-11-01)

- **Claude models in Pi and OpenCode now use prompt caching.** `cn` set both up
  on Chat Completions, where Concentrate does not cache Claude, so every turn was
  billed at the full input price. Both now use the Responses API, as in
  Concentrate's Pi guide. Installing this version fixes `cn pi`, `cn opencode`,
  and tools set up with `cn configure`.
- `cn claude` keeps Claude's prompt cache warm between launches. Without a
  `~/.claude.json` of your own, each launch looked like a new device, so resumed
  sessions re-sent the whole prompt at the cache-write price.
- Pi keeps your MCP servers, extensions, and other settings under `cn pi`.
- Pi and OpenCode show cost estimates with Concentrate prices.
- `cn configure` stores the key in Pi and Codex directly, fixing Pi's
  intermittent `credential-helper` errors. Installing this version converts tools
  you set up with 0.1.0 for you.
- New `cn update`, `cn refresh`, and `cn changelog`. `cn` offers new versions
  when you start it, and installing refreshes the tools you configured.
- `cn logout` also removes the key copies in configured tools.

## 0.1.0

- First beta: Claude Code, OpenCode, and Pi through one Concentrate key; Codex
  with OpenAI models; Cursor desktop in progress.
