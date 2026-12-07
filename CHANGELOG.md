# Changelog

## 0.3.0 (2026-12-07)

- Every Foundry write needs an explicit confirm. `orthanc_cli` still never adds `--apply`. A mutation with `--apply` is refused until `operator_approved` is true, which the agent sets only after the user confirms that plan. Manifest-marked calls (61 in Orthanc 0.7.19) keep the same flag.
- Commands that read a secret from stdin are refused (`connectivity source secret set`, and `connectivity source create-s3 --secret-access-key-stdin`). Arguments that contain a token, a JWT, or a secret environment value are refused. Tool output redacts those values. The server still never reads Orthanc's credential file.
- Logged-out calls keep Orthanc's `configuration-error` and add `meta.hint` telling the operator to run `orthanc onboarding` in a terminal. A missing binary returns `installed: false` and the install command.
- The process timer also covers `--wait`, `--publish-grace`, and `--readback-timeout`, including the command's own default when a boolean `--wait` is set (for example a 15 minute Marketplace publish) and the defaults on `sql wait`, `sql export`, and `repository checks wait`.
- README: install, setup, examples, and a line that this plugin is not affiliated with Palantir. Checked against the Orthanc 0.7.19 manifest (572 commands, 570 visible, 65 groups).
- `LICENSE` is the plain MIT text, so GitHub's license detection reports MIT. `assets/logo.png` is a 512 px PNG of the same mark. `package.json` and `server.json` package the server for the Official MCP Registry (`io.github.zaycruz/orthanc`, npm `orthanc-mcp`). Nothing is published by this change.

## 0.2.0 (2026-12-04)

- Logo is now the orthanc.sh mark (was a placeholder).
- README rewritten for marketplace review: purpose, the requirement to install the official Orthanc binary yourself, component table, Security model, Network, Troubleshooting, Compatibility.
- The server reads its version from `.cursor-plugin/plugin.json`, so the two cannot drift.
- Manifest: shorter description, author name only.
- Skill and `/orthanc-onboard` treat `Filter:RequestBlocked` as a network allowlist problem, not a credentials problem.
- `test/validate.py` now checks the marketplace checklist, pass/fail by section. `test/smoke.mjs` checks the server version matches the manifest.

## 0.1.2 (2026-12-04)

- Checked against Orthanc 0.7.19 (570 visible commands, 65 groups). 0.7.14 had 545 visible commands.
- New Orthanc surfaces are available through `orthanc_help` / `orthanc_cli` with no blocklist changes: AIP Agent discovery and plan-first session writes (`aip-agents list`, versions, sessions list/content/trace/rag-context, and `sessions create|continue|update-title|cancel|delete`); Developer Console Ontology MCP (`dev-console mcp get|enable|disable`), API operations, and project Resource Access Scope; compute module execution auth (`compute auth get|set`, no secrets in `get`) and Function Registry import (`compute functions list|import`); `language-models config` plus `--kind` / `--all` on `language-models list`.
- No new `credential_store`, `input`, or `operator_approval` markers in the 0.7.19 manifest. Existing refusal and approval logic still applies. `compute env get` remains blocked; `compute auth get` is allowed (Orthanc does not expose secrets).
- `orthanc_cli` raises its process timer to cover a command's own `--timeout` or `--timeout-seconds` plus 30 s (e.g. `aip-agents sessions continue`, up to 600 s).
- Flag additions on existing commands (`dev-console scope add|remove --ontology`, `global-branch deploy --type-group`, `proposal merge` entity flags, `language-models list`) are passed through as usual.

## 0.1.1 (2026-11-28)

- `orthanc_status` no longer tells the operator to re-run onboarding when a profile is stored and Foundry returns `Filter:RequestBlocked` (IP allowlist / enrollment). It reports `credentials_stored`, the Foundry error name, and the egress IP.

## 0.1.0 (2026-11-28)

- First release: Orthanc plugin for Grok Bots and Cursor.
- Stdio MCP server (Node, no dependencies, no build step) with `orthanc_help`, `orthanc_cli` and `orthanc_status`.
- `orthanc_cli` always runs `--agent --non-interactive` with the configured profile, never adds `--apply`, refuses credential, token-revealing, profile-changing, self-update and interactive commands, asks for `operator_approved` where the manifest marks a call for operator approval, and cuts outputs over 20,000 chars to a file.
- `orthanc` skill, a short rule, and `/orthanc-onboard`.
- Checked against Orthanc 0.7.14.
