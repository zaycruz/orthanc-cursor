# Changelog

## 0.1.1 (2026-11-28)

- `orthanc_status` no longer tells the operator to re-run onboarding when a profile is stored and Foundry returns `Filter:RequestBlocked` (IP allowlist / enrollment). It reports `credentials_stored`, the Foundry error name, and the egress IP.

## 0.1.0 (2026-11-28)

- First release: Orthanc plugin for Grok Bots and Cursor.
- Stdio MCP server (Node, no dependencies, no build step) with `orthanc_help`, `orthanc_cli` and `orthanc_status`.
- `orthanc_cli` always runs `--agent --non-interactive` with the configured profile, never adds `--apply`, refuses credential, token-revealing, profile-changing, self-update and interactive commands, asks for `operator_approved` where the manifest marks a call for operator approval, and cuts outputs over 20,000 chars to a file.
- `orthanc` skill, a short rule, and `/orthanc-onboard`.
- Checked against Orthanc 0.7.14.
