---
name: orthanc-onboard
description: Check that Orthanc is installed and its Foundry profile works, and tell the operator exactly what to run if not
---

Check the Orthanc setup and report it in a few lines.

1. Call `orthanc_status`.
2. If `installed` is false, tell the operator to install the official binary in a terminal:
   `curl -fsSL https://github.com/zaycruz/orthanc/releases/latest/download/install.sh | sh`
   and add `~/.local/bin` to PATH, or set the plugin's `ORTHANC_BIN` variable.
3. If there is no profile, or `authenticated` is false and `credentials_stored` is not true, tell the operator to run, in their own terminal on the machine this plugin runs on (never in chat):
   `orthanc onboarding`
   or `orthanc auth store --profile NAME --host HOST` and paste the token on stdin.
   To pick a profile for this plugin, set `FOUNDRY_PROFILE` in the plugin's settings.
4. If `credentials_stored` is true but the error is `Filter:RequestBlocked`, the token is fine: the stack blocks this computer's IP. Report the egress IP from `orthanc_status` and say the stack's allowlist or a network route needs to change. Do not suggest re-onboarding.
5. If authenticated, report the version, the active profile and host, and suggest `orthanc_help` to explore.

Never ask the user to paste a token into chat.
