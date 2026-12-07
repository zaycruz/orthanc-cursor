# Orthanc for Grok Bots and Cursor

Official plugin that lets Grok Bots and Cursor agents work in **Palantir Foundry** through [Orthanc](https://orthanc.sh), the agent-native Foundry CLI. Agents discover Orthanc's 572 commands (570 visible) across 65 groups, run reads, and make plan-first writes. Every call returns Orthanc's `foundry-agent-v1` JSON envelope.

> **This plugin does not include Orthanc.** It is a thin, local wrapper around the official `orthanc` binary, which you install yourself (proprietary, separate license, see [License](#license)). Without that binary the tools report `installed: false` and do nothing else. You also need a Foundry stack and a token for it.

This plugin is not affiliated with, endorsed by, or sponsored by Palantir Technologies. Palantir, Foundry, and AIP are products of Palantir Technologies Inc. Orthanc is an independent CLI.

Source: [github.com/zaycruz/orthanc-cursor](https://github.com/zaycruz/orthanc-cursor). The CLI lives at [orthanc.sh](https://orthanc.sh).

## What's inside

| Component | Path | Does |
| --- | --- | --- |
| MCP server | `mcp/server.mjs` | Local stdio server. Node 18+, no dependencies, no build step |
| Skill | `skills/orthanc/SKILL.md` | When and how to use the tools: discover, plan, apply, read back |
| Rule | `rules/orthanc.mdc` | Short reminder: Foundry work goes through Orthanc, plan first |
| Command | `commands/orthanc-onboard.md` | `/orthanc-onboard`: checks the setup and says what to fix |

No hooks and no agents. One MCP server, `orthanc` (shown as `plugin-orthanc-orthanc` in approval prompts).

### Tools

- `orthanc_help`: the command surface from `orthanc agent-manifest`. Lists groups, lists a group, shows one command's schema, or searches by keyword.
- `orthanc_cli`: runs one command path with args. It always adds `--agent --non-interactive` and `--profile` when set, and it never adds `--apply`. See [Security model](#security-model) for what it refuses.
- `orthanc_status`: binary path and version, stored profiles, the active profile, and whether its credentials work (`orthanc verify`). It never returns a token.

## Install

### 1. Orthanc, on the machine the plugin runs on

```sh
curl -fsSL https://github.com/zaycruz/orthanc/releases/latest/download/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
orthanc --version
```

Orthanc supports macOS (Apple Silicon, Intel) and Linux x86_64 with glibc 2.35 or later. The plugin also needs **Node 18 or later** on PATH to run its server.

### 2. Credentials: you, in a terminal on that same machine

```sh
orthanc onboarding
# or
orthanc auth store --profile NAME --host your-stack.palantirfoundry.com   # paste the token on stdin
orthanc configure set-default NAME
```

Orthanc keeps the token in the macOS Keychain, the Linux Secret Service, or a 0600 file (`~/.config/foundry/orthanc-credentials.json`) on a headless host. Never paste a token into an agent chat. The plugin refuses these commands on purpose.

### 3. The plugin

- **Marketplace:** install **Orthanc** from the Cursor Marketplace once it is listed. It is not listed yet.
- **From source (works today):** clone this repository to `~/.cursor/plugins/local/orthanc/`.

Optional settings (Plugins → Configure). Neither is a secret:

| Variable | Default | Meaning |
| --- | --- | --- |
| `ORTHANC_BIN` | `orthanc` on PATH, then `~/.local/bin/orthanc` | Path to the binary |
| `FOUNDRY_PROFILE` | Orthanc's default profile | Which Foundry stack to use |

Then run `/orthanc-onboard`.

### On a Grok Bot

A stdio plugin server runs on the Bot's cloud computer, not on your laptop, so steps 1 and 2 happen on that computer: the Bot (or you, through the computer's terminal) installs Orthanc there, and you enter the token there yourself. See [Security model](#security-model) for what "shared computer" means for that token.

## Security model

**Local only.** The MCP server is a stdio process on the same computer as the plugin. There is no hosted component, no account, and no telemetry. The server makes no network calls of its own: it starts `orthanc` and returns what Orthanc prints. We do not run, and will not add, a remote server that holds Foundry tokens. A remote mode, if one ever exists, would be bring-your-own-token per user.

**Tokens stay in Orthanc's store.** The plugin's two variables are a binary path and a profile name; there is no token variable. The server never reads Orthanc's credential files and never returns a token. `orthanc_status` reports only whether credentials work. As a backstop, bearer tokens, JWTs, and `password=` values are redacted from anything the tools return. Orthanc reads tokens from stdin, not from command-line arguments.

**Commands `orthanc_cli` refuses** (the tool says why, and what the operator can run in a terminal):

- credential input: every command the manifest marks with `credential_store` or `input` (`auth store|delete|mint`, `onboarding`, `configure configure`, `configure profile create`, `configure delete`)
- secret on stdin: `connectivity source secret set`, and `connectivity source create-s3` when `--secret-access-key-stdin` is passed
- token-revealing: `repository git-credential`, `compute env get`
- profile changes: `configure *` other than `configure list`
- self-update: `update`
- interactive: `shell`, and hidden commands
- any path not in the live manifest

**Plan first, then an explicit confirm.** `orthanc_cli` never adds `--apply` or `--yes`. A mutation without `--apply` prints the exact request and changes nothing, including when Orthanc is not logged in. A call that includes `--apply` is a write to Foundry and is refused until `operator_approved` is true. The agent sets that flag only after you confirm the plan it showed you. Some commands also need `--yes` (Orthanc requires it under `--agent` for a permanent write). 61 commands in Orthanc 0.7.19 are additionally marked in the manifest when certain flags are present, for example `solution-design delete`, `global-branch deploy`, and `proposal merge`; the refusal names those flags. The flag is the agent attesting that you said yes to this exact change. Your client's own tool approval is still the gate in front of the tool call, so add an "ask first" rule for this plugin's tools if you want every call to stop for you (for example Grok Bot's Auto Review rules).

**Secrets stay out of the tool.** The server closes the child's stdin, so it cannot feed a token. `connectivity source secret set`, and `connectivity source create-s3` with `--secret-access-key-stdin`, are refused; run them in a terminal. Arguments that contain a token, a JWT, or a value copied from a secret environment variable are refused. If those values show up in output, they are redacted.

**Use a read-only profile to explore.** Orthanc can mark a profile read-only so it refuses every write (`orthanc configure profile set`, run by you). Prefer a least-privilege token.

**Output files.** Results over 20,000 characters are saved to `~/.local/state/orthanc-mcp/outputs/` with mode 0600 and a summary is returned. They can hold Foundry data. Delete them when you are done.

**What this does not protect.** The refusals above bind the MCP tools only. An agent that also has a shell can run `orthanc` directly or read Orthanc's credential store, and the plugin cannot stop that. On a Grok Bot, the computer, its files, and its command-line credentials are shared by all of your Bots, so treat a token stored there as usable by all of them, and sign out or delete it when a Bot no longer needs it.

## Network

Many Foundry stacks restrict who can call them with an IP allowlist or an enrollment egress filter, so a stack that works from your laptop can refuse a Bot's cloud computer. A blocked call returns HTTP 403 `Filter:RequestBlocked; PERMISSION_DENIED` even with a valid token. `orthanc_status` recognizes this, reports `credentials_stored: true`, and shows the egress IP Foundry saw.

Your options, all on your side and none done by the plugin:

- Allow the source IP on your stack. Grok Bot computers share static egress ranges (no dedicated IPs); Grok Bot's docs say to get the current ranges from your account team.
- Route the computer's traffic through a network you control: a member's desktop, or a VPN or exit node you operate (see Grok Bot's "Connect to private networks" docs). That is a pattern you run, not something this plugin configures.
- Run Orthanc from a machine already allowed, such as a self-hosted Cursor worker or your own laptop.

## Troubleshooting

Start with `orthanc_status` (or `/orthanc-onboard`).

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `installed: false`, or `orthanc-unavailable` | Orthanc is not installed on this computer, or not on PATH | Run the installer from step 1, or set `ORTHANC_BIN` |
| Tools missing, or the server does not start | Plugin not loaded, or Node is not on PATH | Start a new session; check `node --version` is 18+; see [Compatibility](#compatibility) |
| `configuration-error: FOUNDRY_HOST is not set` | No profile stored, or no default | You run `orthanc onboarding`, then `orthanc configure set-default NAME` |
| Wrong stack | `FOUNDRY_PROFILE` points elsewhere | Fix or clear the plugin variable |
| `authentication-error` | Token expired or revoked | You re-run `orthanc auth store` in a terminal |
| `authorization-error` with `Filter:RequestBlocked` | Source IP or enrollment filter on the stack | See [Network](#network); re-onboarding will not help |
| other `authorization-error` | The token's user lacks permission | Fix the grant in Foundry |
| `read-only-profile` | The profile is marked read-only | Intended; use another profile to write |
| `operator-approval-required` | A write included `--apply` (or the manifest marks this call) without an explicit confirm | Show the plan, get your yes, retry with `operator_approved: true` |
| `secret-stdin-denied`, `secret-in-arguments-denied` | The command or the arguments would pass a secret through the tool | Run secret input in your own terminal. Never paste a token into chat |
| `*-denied` | A blocked command (see Security model) | Run it yourself in a terminal |
| `unknown-command` | Typo, or a command from a newer Orthanc | Use `orthanc_help`; update Orthanc in a terminal (`orthanc update --apply`) |
| `truncated: true` | Output over the limit | Read `full_output_file` |
| `timeout` on an `--apply` | The write's outcome is unknown | Read the resource back before retrying |

## Compatibility

Tested: the server over stdio against Orthanc 0.7.19 on Linux x86_64 (572 commands, 570 visible, 65 groups), including plan output with no Foundry token. Live reads against a Foundry stack were checked in earlier passes; this environment has no stack, so those calls stop at `configuration-error`. Grok Bot's MCP reference lists stdio as supported, running on the Bot's cloud computer. Not yet confirmed end to end: a Marketplace install of this plugin launching its bundled stdio server inside a Grok Bot. If the tools do not appear after install, open an issue.

Advanced environment for the server: `ORTHANC_MCP_MAX_CHARS` (default 20000), `ORTHANC_MCP_MAX_TIMEOUT_S` (default 1800; the timer also rises to a command's own `--timeout` or `--timeout-seconds` plus 30 s), `ORTHANC_MCP_OUTPUT_DIR`.

## Examples

Tool calls, not shell commands. A write prints a plan until you confirm it.

`orthanc_status` reports the binary and the profile. It never returns a token. `installed: false` means the official binary is missing and includes the install command. `authenticated: false` with a `fix` that names `orthanc onboarding` means this computer is not logged in. A logged-out `orthanc_cli` call keeps Orthanc's `configuration-error` and adds `meta.hint` with the same instruction.

```json
{ "tool": "orthanc_status" }
```

Discover a command before guessing its flags. The same `orthanc_help` surface covers ontology, datasets, builds (`orchestration`), code repositories, pipelines, functions, AIP Agents, Developer Console, and connectivity.

```json
{ "tool": "orthanc_help", "arguments": { "query": "dataset preview" } }
{ "tool": "orthanc_help", "arguments": { "command": "dataset preview" } }
```

Plan a folder. Orthanc returns `"mode": "plan"` and changes nothing, even with no token stored.

```json
{ "tool": "orthanc_cli", "arguments": { "command": "folder create", "args": ["q3-docs", "--parent-folder", "ri.compass.main.folder.…"] } }
```

After you confirm that plan, the agent sends it. `operator_approved` is the explicit confirm. The tool still does not add `--apply` itself.

```json
{ "tool": "orthanc_cli", "arguments": { "command": "folder create", "args": ["q3-docs", "--parent-folder", "ri.compass.main.folder.…", "--apply"], "operator_approved": true } }
```

## Develop

```sh
node test/smoke.mjs        # real orthanc on PATH: stdio, plan-first, refusals
node test/policy.mjs       # fake orthanc: confirm-before-write, secrets, timeouts, missing binary
python3 test/validate.py   # marketplace-readiness checks, pass/fail by section
```

## License

The plugin is MIT (see `LICENSE`). The Orthanc binary is proprietary software under its own license, installed separately and never bundled here.
