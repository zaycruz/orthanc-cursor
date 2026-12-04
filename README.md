# Orthanc for Grok Bots and Cursor

Official plugin that lets Grok Bots and Cursor agents work in **Palantir Foundry** through [Orthanc](https://orthanc.sh), the agent-native Foundry CLI. Agents discover Orthanc's 570 commands across 65 groups, run reads, and make plan-first writes, all returning the `foundry-agent-v1` JSON envelope.

The plugin wraps the official `orthanc` binary. It does not include it, and Foundry tokens never pass through the agent.

Source: [github.com/zaycruz/orthanc-cursor](https://github.com/zaycruz/orthanc-cursor). The Orthanc CLI itself lives at [orthanc.sh](https://orthanc.sh).

## What's inside

| Component | Path | Does |
| --- | --- | --- |
| MCP server | `mcp/server.mjs` | Stdio server, Node 18+, no dependencies, no build step |
| Skill | `skills/orthanc/SKILL.md` | When and how to use the tools: discover, plan, apply, read back |
| Rule | `rules/orthanc.mdc` | Short reminder: Foundry work goes through Orthanc, plan first |
| Command | `commands/orthanc-onboard.md` | `/orthanc-onboard`: checks the setup and says what to fix |

### Tools

- `orthanc_help`: the command surface from `orthanc agent-manifest`. Lists groups, lists a group, shows one command's schema, or searches by keyword.
- `orthanc_cli`: runs one command path with args. It always adds `--agent --non-interactive` and `--profile` when set, and it never adds `--apply`. It refuses `auth *`, `onboarding`, `configure *` (except `configure list`), `repository git-credential`, `compute env get`, `update` and interactive shells. Where the manifest marks a call for operator approval, it requires `operator_approved: true`. Calls time out (300 s by default, 1800 s max; raised automatically to a command's `--timeout` or `--timeout-seconds` plus 30 s), and output over 20,000 chars is saved to `~/.local/state/orthanc-mcp/outputs/` with a summary returned.
- `orthanc_status`: binary path and version, profiles, the active profile, and whether its credentials work (`orthanc verify`). It never returns a token.

## Install

### 1. Orthanc (on the machine the agent runs on)

```sh
curl -fsSL https://github.com/zaycruz/orthanc/releases/latest/download/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
orthanc --version
```

Supported: macOS (Apple Silicon, Intel) and Linux x86_64 with glibc 2.35 or later. This plugin release was checked against Orthanc 0.7.19.

### 2. Credentials (operator only, in your own terminal)

```sh
orthanc onboarding
# or
orthanc auth store --profile NAME --host your-stack.palantirfoundry.com   # paste the token on stdin
orthanc configure set-default NAME
```

Orthanc stores the token in the macOS Keychain, the Linux Secret Service, or a 0600 file on a headless host. Never paste a token into an agent chat.

### 3. The plugin

- **Cursor Marketplace / Grok Bot:** install **Orthanc** from Plugins, or run `/add-plugin orthanc`.
- **Local:** clone [zaycruz/orthanc-cursor](https://github.com/zaycruz/orthanc-cursor) to `~/.cursor/plugins/local/orthanc/`.

Optional settings (Plugins → Configure):

| Variable | Default | Meaning |
| --- | --- | --- |
| `ORTHANC_BIN` | `orthanc` on PATH, then `~/.local/bin/orthanc` | Path to the binary |
| `FOUNDRY_PROFILE` | Orthanc's default profile | Which Foundry stack to use |

Then run `/orthanc-onboard`.

Advanced environment for the server: `ORTHANC_MCP_MAX_CHARS` (default 20000), `ORTHANC_MCP_MAX_TIMEOUT_S` (default 1800), `ORTHANC_MCP_OUTPUT_DIR`.

## Develop

```sh
node test/smoke.mjs       # starts the server over stdio and exercises every tool
```

## License

The plugin is MIT (see `LICENSE`). The Orthanc binary is proprietary software under its own license, installed separately.
