# Tool compatibility

## Models

Refresh the Claude Code compatible catalog with `cn models claude --refresh --limit 200`.

Each tool's own model picker lists Concentrate models while it runs under `cn`. Claude and Codex can remember an in-session model change as the next cn default by reading the session files; they save only a recognized model that differs from the launch model. Pi and OpenCode do not save in-session selections as cn defaults. Codex's reader is untested against a real install.

Claude Code's picker includes every model marked Claude Code compatible in the catalog, with the selected model first. There is no shortlist limit.

For custom model IDs such as GLM, `cn claude` supplies the catalog's context limit through `CLAUDE_CODE_MAX_CONTEXT_TOKENS`. A temporary `cn-context` mod updates that value when you switch models, and checks it again before prompts and commands such as `/context` and `/compact`. Native Claude IDs and `[1m]` IDs keep Claude's own handling; unknown or missing catalog data clears the previous automatic limit. An explicit environment value takes priority and remains fixed for that session. This needs Claude Code 2.1.302+ with mods enabled (no `--bare`, `--safe-mode`, or `disableAllHooks`). The mod is loaded only for that launch and is removed when it exits (a `--bg` session's copy stays until no background session uses it); it does not change your saved Claude settings. Context sizing itself leaves the auto-compaction preference unchanged. See [Claude's custom-model context documentation](https://code.claude.com/docs/en/model-config#correct-the-window-for-a-gateway-or-custom-model-id).

The same mod also synchronizes output and reasoning compatibility for custom models:

- Output requests keep Claude Code's 32K default, capped at the selected model's catalog limit. An explicit `CLAUDE_CODE_MAX_OUTPUT_TOKENS` preference is honored up to that limit. Native or unknown models restore the original preference.
- Models explicitly marked as not supporting reasoning have the `thinking` parameter omitted. An explicit `CLAUDE_CODE_DISABLE_THINKING` override is preserved.
- At each request, supported named effort levels are checked for that request's model. An unsupported selection maps down to a supported level, or up to the lowest supported level when none is below it. cn uses the levels common to the catalog's provider entries.

Claude Code still owns the effort picker UI: cn does not hide unsupported rows. Its request hook cannot express `none` or `minimal` effort, so those cases remain subject to the gateway's existing effort normalization. This does not add image/tool UI gating or change the auto-mode classifier. Context, output, and thinking overrides are process-wide; mixed custom-model subagents still need separate compatibility validation.

Run `node research/capability-switch-probe.mjs` to verify outgoing fields with the real Claude Code client against a localhost mock. It uses a dummy key and an isolated home, exercises repeated model switches, and makes no paid calls.

## Session history

Claude Code and Codex can remember model changes from the session launched by cn. Scripted runs, resumed sessions, and explicit forwarded model flags are not remembered. Codex session reading has not been verified against a real Codex installation. Pi and OpenCode model recall is not supported.

Pi manages its own sessions in its normal directory, including `--session-dir` and `--no-session` overrides. Older cn sessions remain in `pi-sessions/` and can be opened by their full file path.

## OpenCode v1 and v2

cn detects OpenCode's generation and supplies its native configuration shape. v1 receives `provider`, `modalities`, and reasoning variants; v2 receives `providers`, `capabilities`, and explicit variants. Both receive each model's known context and output limits. Explicit v2 reasoning variants also support releases that do not yet read `capabilities.reasoning`. Unknown limits are omitted, leaving the tool's own fallback behavior.

OpenCode v2 needs `--standalone` so it uses a private server that reads this launch's configuration. v1 rejects that flag, so cn adds it only when the installed client advertises it or reports version 2+. `cn doctor` shows the installed version.

Remembering a model you switched to inside OpenCode is not supported, because OpenCode keeps sessions in a database.

## Classifier behavior

For non-Claude sessions, cn selects the session model for the auto-mode classifier unless you override `CLAUDE_CODE_AUTO_MODE_MODEL`. This setting is chosen at launch and does not follow in-session model switches. The experiments and limitations are documented in [research notes](../research/README.md).

## Pi model capabilities

Pi receives per-model `contextWindow`, `maxTokens`, input modalities, and reasoning support. When the catalog supplies reasoning effort levels, cn maps those into Pi's `thinkingLevelMap`: unsupported levels are disabled, `none` maps to Pi's `off`, and `max` remains selectable only when advertised. Missing effort metadata leaves Pi's built-in behavior in place. These are model definitions, so each selection uses that model's own values.

## Codex model capabilities

cn lists GPT-5.6 and newer models for Codex for now. Codex runs them in code mode, so MCP and app tools load on demand.

cn reads the installed Codex client's bundled catalog with `codex debug models --bundled`, uses its standard `gpt-5.5` entry (or another standard entry) as a template, and passes the resulting file through `model_catalog_json`. This preserves the installed client's instructions, tool configuration, and catalog fields instead of inventing a schema. If no suitable template is available, catalog preparation fails and the launcher warns before using the normal picker.

The generated catalog replaces the model ID, context window, image support, and advertised reasoning levels. Context expansion is capped at the advertised window; OpenAI-specific response transport, hosted search, and speed tiers are disabled for Concentrate. The default effort prefers `medium`, then `low`, then the first supported level. Explicitly non-reasoning models have no reasoning choices. Missing context uses the bundled template's fallback; missing effort metadata offers no invented levels.

cn validates this catalog with the installed Codex client before using it. If validation fails, it warns and falls back to Codex's normal picker. Codex 0.162.1 accepts and preserves these fields. No supported per-model output-token cap was established for this client, so cn does not claim to enforce one.

## Permanent native configuration

`cn configure <tool>` records the previous values, writes native configuration, and leaves the original executable and shell profile in place. `cn reset <tool>` restores the original file bytes when untouched; when a file was edited, it restores fields still matching cn’s values and reports the edits it preserved. Changed helper/catalog files are retained rather than deleted. Restore records containing originals are private.

- **Claude Code:** writes routing, a saved-key helper, the default model, and the model picker to `settings.json`. Configure also installs the existing capability mod through a private local marketplace. The installed Claude CLI prepares its plugin registration in an isolated directory; cn saves only that plugin’s native registration and files, with restore records. The mod follows context, output, and reasoning compatibility during direct launches as it does during `cn claude`. Explicit environment preferences are read at session startup. Session launches disable the saved copy and load a fresh mod from the current catalog. This needs Claude 2.1.302+ and mods enabled. It does not configure Claude Desktop gateway profiles. Seeding Claude’s cache fields alone did not apply the expected custom-model windows in the tested headless session, so cn uses a mod instead.
- **Codex:** writes a `concentrate` provider (the same name `cn codex` launches use, so threads resume in either mode) with command-backed authentication and a persistent validated model catalog into `config.toml`. The CLI and desktop app share that file, but existing threads, selected profiles, and managed configuration can override defaults; cn does not migrate threads or restart the desktop app.
- **OpenCode:** writes the installed generation’s provider shape and model metadata to the global JSON/JSONC configuration, and references a private credential file using OpenCode’s `{file:...}` substitution. `cn key` refreshes the native key when it still matches cn’s previous value; `cn logout` resets that integration. Restart any background OpenCode server after Configure or Reset.
- **Pi:** writes the default provider/model to `settings.json` and the model catalog to `models.json`, with a command-backed key resolver. The existing providers and `auth.json` are preserved. This uses Pi’s native custom-provider configuration.

The catalog is refreshed when Configure runs. Model changes made through `cn model` also attempt to refresh an already configured tool. Direct client sessions may save their own model choices. External environment variables and higher-priority project/managed settings can override native defaults, and Reset leaves those independently managed sources alone.

## Coding tool identification

Both `cn` launches and permanent Configure add a static `X-App` header to the
Concentrate connection: `codex`, `opencode`, or `pi`. Existing values are
preserved, including differently capitalized header names. Claude Code keeps
its own built-in identification header. No user or session information is added.
Reset uses the normal restore record to remove cn's configuration changes.
The gateway must read this header before it can use it for reporting or routing.

## Cursor desktop

`cn configure cursor` configures the Cursor desktop editor, following the native
setup. It requires an initialized Cursor profile,
a saved Concentrate API key, `sqlite3`, and `pgrep`. Quit Cursor first; cn checks
that it is closed instead of terminating or reopening the app.

cn updates `useOpenAIKey`, `openAIBaseUrl`, `aiSettings.userAddedModels`, and
`aiSettings.modelOverrideEnabled` in Cursor's `User/globalStorage/state.vscdb`.
The base URL is `https://api.concentrate.ai/v1`; Concentrate's Chat Completions
route already adapts Cursor's flat tools and `tool_choice: validated` format.
Only catalog models marked as supporting tool calls are added, except Claude
models: Cursor sends them through Chat Completions without a cache hint, so they
would not be cached. Existing custom
models and disabled-model preferences are kept. Choose models inside Cursor;
cn does not set their context windows, output caps, or reasoning controls.
The catalog is currently public, not filtered by account/key policies.

Cursor stores a static API key and sends it, along with requests, through its own
servers before reaching Concentrate. There is no credential-helper integration.
Tab completions remain on Cursor's models, and the setup does not cover the
separate Cursor CLI or guarantee routing of Auto/Composer features. Custom
`X-App` injection is not implemented for Cursor.

Settings, credentials, and a restore record are changed together in one SQLite
transaction. A concurrent change aborts the transaction. Reset restores saved
values that still match cn's changes, preserving later edits and unrelated rows.
It restores settings values, not the database's original bytes. If Cursor has
encrypted or replaced the key, cn preserves it because ownership cannot be
verified and reports that it needs review in Cursor's settings. A fresh explicit
Configure after Reset uses the preserved state as its new baseline.

`cn key` refreshes an unchanged managed key while Cursor is closed. Logout and
global Reset include Cursor's integration; a running app blocks those operations
rather than leaving an undisclosed native credential copy. Encrypted or edited
credentials are preserved and reported. Windows setup is not supported; Linux
editor testing remains outstanding.

Validation covers fixture databases and a Cursor-format gateway request. A full
Cursor desktop session has not been tested on this machine.

## GitHub Copilot CLI

`cn copilot` runs GitHub Copilot CLI with `COPILOT_PROVIDERS_CONFIG` pointing at a
private temporary `providers.json`, removed when Copilot exits. It holds your own
providers and models from `$COPILOT_HOME/providers.json` (default
`~/.copilot/providers.json`) plus three Concentrate providers, each with an
`X-App: copilot-cli` header:

- `concentrate-claude`: type `anthropic`, base URL `https://api.concentrate.ai`,
  for Claude models, which are cached on the Messages API.
- `concentrate-openai`: type `openai`, `wireApi: "responses"`, for OpenAI models.
- `concentrate`: type `openai`, `wireApi: "completions"`, for every other model.

Copilot CLI chooses the wire format per provider, not per model, so the split
is by provider. Each catalog model that supports tool calls is listed with its
display name, context window, output limit, a prompt limit of context minus
output, and whether it supports tool calls, images and reasoning effort. cn starts Copilot with
`--model <provider>/<model>` unless you pass `--model` yourself. In this file the
key is read with `apiKeyCommand: "printenv CONCENTRATE_API_KEY"` from the
session's environment, so it is not written to disk. Organization MCP servers
are added with `--additional-mcp-config` for the session. Copilot's own login,
sessions and settings stay in `$COPILOT_HOME`; no GitHub sign-in is needed for
Concentrate models.

`cn configure copilot-cli` writes the same providers into
`$COPILOT_HOME/providers.json` with the key as `apiKey`, as Copilot itself does
for keys added in `/model`, and keeps the file private. Providers and models of
your own, and any other fields, are kept. A provider of yours that already uses
one of the three names stops setup. Configure again replaces cn's entries with
the current catalog; `cn key` rewrites their key; Reset, Logout and global Reset
remove only them, and delete the file if cn created it and nothing else is left.
In-session model changes are not saved as cn defaults.

Validation covers fixture files and Copilot CLI 1.0.115 against Concentrate,
with tool calls on Claude, GPT and DeepSeek models.

## GitHub Copilot app

`cn configure copilot-app` configures the GitHub Copilot desktop app on macOS. It
requires an initialized app profile (`~/.copilot/data.db`, or `$COPILOT_HOME`),
a saved Concentrate API key, `sqlite3`, and `pgrep`. Quit the app first; cn checks
for its `github` process instead of terminating it.

cn inserts one `custom` row into `model_providers`, named "Concentrate AI",
with `baseUrl` `https://api.concentrate.ai/v1`, `wireApi: "completions"`,
`authKind: "none"`, and a `headersJson` string carrying the `Authorization` and
`X-App: copilot` headers. Each catalog model that supports tool calls becomes a
`provider_models` row: id and wire model from the catalog id, display name,
context and output limits, vision support, and `supported_reasoning_efforts` as a
JSON array limited to the levels the app accepts (`low`, `medium`, `high`,
`xhigh`, `max`). Claude models get `wire_api_override: "responses"`, which they
need for prompt caching. Other models stay on Chat Completions because on the
Responses API the app sends a `tool_search` tool that Concentrate does not accept
yet.

The provider id is kept in cn's restore record. Configure again replaces that
provider's models with the current catalog, recreating the provider if it was
deleted in the app. Reset, Logout, and global Reset delete only that provider and
its models; a provider added in the app's own settings is never changed.
Setups made with `cn configure copilot` before the app was renamed
`copilot-app` are recognized as the app. `cn key`
rewrites its header while the app is closed. Windows and Linux are not supported.

Validation covers fixture databases built from the app's schema. A full app
session through Concentrate has not been tested yet.

## Zed

`cn configure zed` edits Zed's settings file (`~/.config/zed/settings.json` on
macOS; `$XDG_CONFIG_HOME/zed/settings.json`, or `~/.config/zed`, on Linux) in
place, keeping comments and formatting. It adds
`language_models.openai_compatible.Concentrate` with `api_url`
`https://api.concentrate.ai/v1` and one `available_models` entry per catalog
model that supports tool calls: the catalog id as `name`, the display name,
the context size as `max_tokens` (128,000 when unknown), the output limit as
`max_output_tokens`, and capabilities `tools`, `parallel_tool_calls`, and
`prompt_cache_key` on, with `images` matching the model. `prompt_cache_key`
lets Claude reuse its prompt cache between turns. OpenAI models that Codex
runs set `chat_completions` to false so Zed uses the Responses endpoint; all
other models, Claude included, use Chat Completions. Reasoning models get a
`reasoning_effort` (medium when offered, otherwise their lowest level above
none), which turns on thinking in the agent panel. Reasoning models other than
Claude and Responses models set `interleaved_reasoning`, so Zed sends their
earlier thinking back during tool calls.
When `agent.default_model` is unset, cn sets it to Claude Sonnet under the
Concentrate provider.

On macOS the key is stored as an internet password with the `api_url` as its
server and `Bearer` as its account, which is where Zed reads it. cn passes the
key to `security` on standard input, never on its command line, and lets
installed Zed apps read it without a prompt. On Linux cn does not write a key:
Zed reads `CONCENTRATE_API_KEY` from its environment, or you can enter the key
in Zed's agent settings.

Configure again (or `cn refresh`) replaces the model list. A default model you
picked in Zed afterward is yours: Configure and Reset leave it alone. Reset,
Logout, and global Reset remove the provider, the default model if cn set it,
and the keychain entry if cn created it. `cn key` replaces the keychain copy.
Zed does not need to be closed for any of these. Windows is not supported.

## DeepSeek Harness

`cn configure dsh` edits the desktop app's profile in `$DSH_HOME`, or
`~/.dsh`, and needs the app to have created `profiles/desktop` first. In
`profiles/desktop/cordis.patch.yml` it adds two providers to the `llm-pi-ai`
entry's `config.providers`, creating the entry if needed and keeping other
entries, providers, comments, and `!!js` expressions:

- `concentrate`: `openai-responses` at `https://api.concentrate.ai/v1`, with
  every catalog model that supports tool calls except Claude 4.5 and newer.
- `concentrate-claude`: `anthropic-messages` at `https://api.concentrate.ai`,
  with Claude 4.5 and newer, so Claude prompts are cached. Claude 4.6 and newer
  think adaptively.

Each model lists its id, name, input types, context size and output limit when
known (128,000 tokens of context otherwise), and its effort levels as
`reasoningEfforts` (`off` sends `none`). Both providers read the key through
`apiKeyEnv: CONCENTRATE_API_KEY`, which cn saves under `refs` in
`.credentials.yaml`, adding `version: 1` to a new file. That file outranks the
environment for the desktop app.

Configure again (or `cn refresh`) replaces the model lists. `cn key` replaces
the saved key. Reset, Logout, and global Reset remove the two providers and
the key, leaving edits made since. Quit and reopen the app to see a change.
DeepSeek Harness's headless profile ignores the credentials file and reads
`CONCENTRATE_API_KEY` from its environment.
