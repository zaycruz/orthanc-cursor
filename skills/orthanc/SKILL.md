---
name: orthanc
description: Use for any Palantir Foundry task (ontology, datasets, builds, code repositories, pipelines, functions, connectivity, streams, automations, Marketplace, SQL, AIP Agents, Developer Console, compute modules, language models, global branches) through the Orthanc MCP tools orthanc_help, orthanc_cli and orthanc_status. Read before the first Foundry read or write.
---

# Palantir Foundry through Orthanc

This plugin is not affiliated with Palantir Technologies. Orthanc is the path into Foundry. Three tools:

- `orthanc_status`: is orthanc installed, which profile is active, do its credentials work. Run it first in a session, and whenever a call fails with `authentication-error`, `configuration-error` or `profile-error`.
- `orthanc_help`: the command surface from `orthanc agent-manifest`. No args lists groups; `group` lists a group and how it works; `command` gives one command's exact args and flags; `query` searches.
- `orthanc_cli`: runs one command path with args and returns the `foundry-agent-v1` envelope (`data`, `errors`, `warnings`, `pagination`, `meta`). The tool adds `--agent`, `--non-interactive` and the profile.

Orthanc 0.7.19 also covers AIP Agent discovery and sessions (`aip-agents list`, `sessions content|trace|rag-context`, plan-first `sessions create|continue|update-title|cancel|delete`), Developer Console Ontology MCP (`dev-console mcp get|enable|disable`), application operations and project scope, compute module execution auth and function import (`compute auth get|set`, `compute functions list|import`; `compute auth get` does not expose secrets, unlike the blocked `compute env get`), and `language-models config`. Discover the exact flags with `orthanc_help` before running them.

## How to work

1. **Discover before running.** Find the command with `orthanc_help` (`query`, then `command`). Use only flags the schema lists. Do not guess paths.
2. **Find before you create.** Search for an existing resource (`search`, `resource search`, `ontology object-search`) and read it and its dependencies before changing it.
3. **Plan first.** Run a mutation without `--apply`. Orthanc prints the exact request (`"mode": "plan"` or `"dry-run"`) and changes nothing, even when no token is stored. Show the user the plan in plain words.
4. **Apply only with an explicit confirm.** Add `--apply` only when the user confirmed that plan. Every `--apply` write is refused until you pass `operator_approved: true`, which you set only after that yes. Some commands also need `--yes`, `--expect`, or `--expect-head`; take those values from the plan or the command schema. When the manifest marks extra flags, the refusal names them. The tool never adds `--apply` or `--yes` for you.
5. **Prefer branches.** Do ontology, dataset and code work on a work branch or global branch, not on `main`/`master`, unless the user says otherwise.
6. **Read back.** After an apply, read the resource again and confirm the result. A timed-out `--apply` has an unknown outcome: read back before retrying.

## Envelopes and errors

- Exit 0 and empty `errors` is success. Each error has a `type` (`usage-error`, `authentication-error`, `not-found`, `api-error`, ...) and API errors say whether a retry can help.
- `pagination` carries the next page token; pass it with the flag the command's schema names.
- An output over the size limit comes back as `truncated: true` with `full_output_file`; read that file for the rest.
- `Filter:RequestBlocked` (HTTP 403) is a network allowlist or enrollment filter on the stack, not a bad token. `orthanc_status` shows the egress IP. Tell the user; do not ask for a token or suggest re-onboarding.
- `installed: false` means the official `orthanc` binary is missing on this computer. Give the install command from `orthanc_status`. Do not invent a token.
- `configuration-error` (`FOUNDRY_HOST is not set`) or `authentication-error` means this computer is not logged in. `meta.hint` and `orthanc_status` say what the operator runs in a terminal. Do not ask them to paste a token.
- Waiting commands (`repository checks wait`, `sql wait`, `orchestration builds` polling, `aip-agents sessions continue`) take their own `--timeout` (sessions continue allows 1–600 s). `orthanc_cli` raises its process timer to that value plus 30 s; you can still set `timeout_seconds` yourself.

## Never

- Never call Foundry REST APIs directly, and never fall back to another CLI or `curl` when Orthanc lacks a command. Say it is an Orthanc gap, name the command you needed, and stop that step.
- Never ask for, accept, or handle a Foundry token, and never put a token or other secret in tool arguments. Credential setup is the operator's job in their own terminal: `orthanc onboarding`, or `orthanc auth store --profile NAME --host HOST` with the token on stdin. The tool refuses `auth *`, `onboarding`, `configure *` (except `configure list`), `repository git-credential`, `compute env get`, `connectivity source secret set`, `connectivity source create-s3 --secret-access-key-stdin`, `update`, and interactive shells.
- Never run raw `orthanc` in a shell to get around a refusal.
