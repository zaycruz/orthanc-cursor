#!/usr/bin/env node
// Orthanc MCP server: stdio, zero dependencies, Node >= 18.
// Wraps the official `orthanc` binary (https://orthanc.sh). Never bundles it.
// Tools: orthanc_help, orthanc_cli, orthanc_status.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

// One source of truth for the version: the plugin manifest next to this server.
function pluginVersion() {
  try {
    const manifest = join(dirname(fileURLToPath(import.meta.url)), '..', '.cursor-plugin', 'plugin.json')
    return JSON.parse(readFileSync(manifest, 'utf8')).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}
const SERVER_INFO = { name: 'orthanc', version: pluginVersion() }
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']
const MAX_CHARS = intEnv('ORTHANC_MCP_MAX_CHARS', 20_000)
const DEFAULT_TIMEOUT_S = 300
const MAX_TIMEOUT_S = intEnv('ORTHANC_MCP_MAX_TIMEOUT_S', 1800)

// ---------- config ----------

function intEnv(name, fallback) {
  const n = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** A plugin variable left unset may arrive empty or as the literal `${VAR}`. */
function setting(name) {
  const v = (process.env[name] ?? '').trim()
  if (v === '' || /^\$\{[^}]*\}$/.test(v)) return undefined
  return v
}

function resolveBin() {
  const explicit = setting('ORTHANC_BIN')
  if (explicit) return explicit
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir && existsSync(join(dir, 'orthanc'))) return join(dir, 'orthanc')
  }
  const local = join(homedir(), '.local', 'bin', 'orthanc')
  return existsSync(local) ? local : 'orthanc'
}

function childEnv() {
  const env = { ...process.env }
  for (const k of ['ORTHANC_BIN', 'FOUNDRY_PROFILE']) if (setting(k) === undefined) delete env[k]
  return env
}

function spillDir() {
  const base = setting('ORTHANC_MCP_OUTPUT_DIR') ?? join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'orthanc-mcp', 'outputs')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  return base
}

// ---------- running orthanc ----------

/** Run orthanc with argv (no shell). stdin is closed so nothing can be fed a token. */
function run(argv, timeoutMs) {
  const bin = resolveBin()
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let child
    try {
      child = spawn(bin, argv, { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolve({ bin, spawnError: String(err?.message ?? err) })
      return
    }
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    }, timeoutMs)
    child.stdout.on('data', d => (stdout += d))
    child.stderr.on('data', d => (stderr += d))
    child.on('error', err => {
      clearTimeout(timer)
      resolve({ bin, spawnError: err.code === 'ENOENT' ? `orthanc not found (${bin})` : String(err.message) })
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ bin, code, stdout, stderr, timedOut })
    })
  })
}

function parseEnvelope(text) {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && v.schema_version ? v : null
  } catch {
    return null
  }
}

// Values of secret-shaped environment variables. Used only to keep them out of
// tool output and to refuse them as arguments. Never logged.
function secretValues() {
  const vals = []
  for (const [k, v] of Object.entries(process.env)) {
    if (!v || v.length < 12 || /^\$\{[^}]*\}$/.test(v)) continue
    if (/TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL/i.test(k)) vals.push(v)
  }
  return vals.sort((a, b) => b.length - a.length)
}

// Defense in depth: Orthanc already keeps tokens out of output.
function redact(text) {
  let out = text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]')
    .replace(/(password=)\S+/gi, '$1[REDACTED]')
  for (const v of secretValues()) out = out.split(v).join('[REDACTED]')
  return out
}

function argsContainSecret(args) {
  const blob = args.join('\n')
  if (/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(blob)) return true
  if (/(?:Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/i.test(blob)) return true
  return secretValues().some(v => blob.includes(v))
}

// ---------- manifest ----------

let manifestCache = null

async function manifest() {
  const bin = resolveBin()
  let mtime = 0
  try { mtime = statSync(bin).mtimeMs } catch {}
  if (manifestCache && manifestCache.bin === bin && manifestCache.mtime === mtime) return manifestCache.data
  const r = await run(['--agent', '--non-interactive', 'agent-manifest'], 60_000)
  if (r.spawnError) throw new Error(r.spawnError)
  const env = parseEnvelope(r.stdout)
  if (!env?.data?.commands) throw new Error(`agent-manifest failed: ${(r.stderr || r.stdout).slice(0, 500)}`)
  manifestCache = { bin, mtime, data: env.data }
  return env.data
}

function findCommand(m, path) {
  const want = path.trim().replace(/^orthanc\s+/, '').replace(/\s+/g, ' ')
  return m.commands.find(c => c.path === want)
}

// ---------- policy ----------

// Commands that hand a secret to the caller or replace the binary. Run these in a terminal.
const TOKEN_REVEALING = new Map([
  ['repository git-credential', 'prints the active profile token (password=...)'],
  ['compute env get', 'writes a secret environment value to a file or the clipboard'],
])
const ALLOWED_CONFIGURE = new Set(['configure list'])

/** An argument whose own secret value is read from stdin. A help line that only names another flag is not a match. Positional secrets always qualify; flags qualify only when the caller passed them. */
function stdinSecretArg(cmd, flags) {
  for (const a of cmd.args ?? []) {
    const flag = (a.flag ?? '').toLowerCase()
    const name = (a.name ?? '').toLowerCase()
    const help = (a.help ?? '').toLowerCase()
    const reads = flag.includes('stdin') || name.includes('stdin') || /\bfrom stdin\b/.test(help)
    if (!reads) continue
    const blob = `${flag} ${name} ${help} ${(cmd.description ?? '').toLowerCase()}`
    if (!/secret|token|password|credential|access key/.test(blob)) continue
    if (!a.flag || flags.has(a.flag)) return a.flag || a.name
  }
  return null
}

function refusal(cmd) {
  if (cmd.credential_store || cmd.input) {
    return { type: 'credential-command-denied', message: `'${cmd.path}' reads or changes stored Foundry credentials. The operator runs it in their own terminal, e.g. \`orthanc auth store --profile NAME --host HOST\` with the token on stdin. orthanc_cli never reads, prints, or stores a token.` }
  }
  for (const [prefix, why] of TOKEN_REVEALING) {
    if (cmd.path === prefix || cmd.path.startsWith(prefix + ' ')) return { type: 'token-revealing-command-denied', message: `'${cmd.path}' ${why}, so orthanc_cli never runs it. Run it in your own terminal.` }
  }
  if (cmd.path.startsWith('configure ') && !ALLOWED_CONFIGURE.has(cmd.path)) {
    return { type: 'profile-command-denied', message: `'${cmd.path}' changes local profiles (default or read-only mark). The operator runs it in a terminal; orthanc_cli selects the profile through FOUNDRY_PROFILE.` }
  }
  if (cmd.mutation_risk === 'replaces-binary' || cmd.path === 'update') {
    return { type: 'self-update-denied', message: `'${cmd.path}' replaces the orthanc binary. The operator updates orthanc in a terminal (\`orthanc update --apply\`).` }
  }
  if (cmd.hidden || cmd.path === 'shell' || cmd.path.startsWith('shell ')) {
    return { type: 'interactive-command-denied', message: `'${cmd.path}' is interactive and cannot run through MCP.` }
  }
  return null
}

function flagSet(args) {
  return new Set(args.filter(a => a.startsWith('-')).map(a => a.split('=')[0]))
}

/** True when the manifest marks this call for explicit operator approval. */
function needsOperatorApproval(cmd, flags) {
  const rule = cmd.operator_approval
  if (!rule) return false
  if (Array.isArray(rule.when_all_flags)) return rule.when_all_flags.every(f => flags.has(f))
  return true
}

/**
 * Every Foundry write requires operator_approved. A mutation with --apply is a write.
 * Manifest gates (some of which are not --apply) are writes too.
 * Returns an error message, or null when the call may run.
 */
function writeBlocked(cmd, flags, operatorApproved) {
  const applying = cmd.kind === 'mutation' && flags.has('--apply')
  const manifestGate = needsOperatorApproval(cmd, flags)
  if (!applying && !manifestGate) return null
  if (operatorApproved === true) return null
  if (manifestGate) {
    const matched = [...flags].filter(f => cmd.operator_approval?.when_all_flags?.includes(f))
    return `The Orthanc manifest marks '${cmd.path}' with ${matched.join(' ') || 'this call'} for operator approval (scope: ${cmd.operator_approval_scope ?? 'unspecified'}). Show the user the plan (run without --apply), get their explicit yes, then retry with operator_approved: true.`
  }
  return `'${cmd.path}' changes Foundry only when --apply is set. orthanc_cli never adds --apply, and it does not send a write unless operator_approved is true. Run the command without --apply, show the user the plan, and retry with operator_approved: true only after they confirm that exact change.`
}

// ---------- results ----------

function errorEnvelope(type, message, extra = {}) {
  return { schema_version: 'foundry-agent-v1', data: null, errors: [{ type, message }], warnings: [], pagination: null, meta: { source: 'orthanc-mcp', not_run: true, ...extra } }
}

function textResult(obj, isError = false) {
  return { content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }], isError }
}

/** Return the envelope; when it is too big, write it to a file and return a bounded summary. */
function boundedEnvelope(raw, label) {
  const text = redact(raw)
  if (text.length <= MAX_CHARS) return text
  const file = join(spillDir(), `${new Date().toISOString().replace(/[:.]/g, '-')}-${label.replace(/[^a-z0-9]+/gi, '-')}.json`)
  writeFileSync(file, text, { mode: 0o600 })
  const env = parseEnvelope(text)
  const summary = {
    truncated: true,
    full_output_file: file,
    full_output_chars: text.length,
    note: `Output over ${MAX_CHARS} chars was cut; read the file for the whole envelope.`,
  }
  if (env) {
    Object.assign(summary, {
      schema_version: env.schema_version,
      errors: env.errors,
      warnings: env.warnings,
      pagination: env.pagination,
      meta: env.meta,
      data_shape: shape(env.data),
    })
    const budget = Math.max(2000, MAX_CHARS - JSON.stringify(summary).length - 200)
    summary.data_preview = JSON.stringify(env.data).slice(0, budget)
  } else {
    summary.preview = text.slice(0, MAX_CHARS - 500)
  }
  return JSON.stringify(summary, null, 2)
}

function shape(v) {
  if (Array.isArray(v)) return { type: 'array', length: v.length }
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Array.isArray(x) ? `array(${x.length})` : x === null ? 'null' : typeof x]))
  }
  return typeof v
}

// ---------- tools ----------

const TOOLS = [
  {
    name: 'orthanc_help',
    description:
      'Discover the Orthanc CLI command surface for Palantir Foundry (orthanc agent-manifest). Call before orthanc_cli. ' +
      'No arguments: list command groups. `group`: list that group\'s commands and how it works. `command`: full schema of one command path (args, flags, kind, auth, approval). `query`: keyword search across command paths and descriptions.',
    inputSchema: {
      type: 'object',
      properties: {
        group: { type: 'string', description: "Command group, e.g. 'ontology', 'dataset', 'repository'." },
        command: { type: 'string', description: "Full command path, e.g. 'dataset preview' or 'ontology object-search'." },
        query: { type: 'string', description: 'Keywords to search across command paths and descriptions.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'orthanc_cli',
    description:
      'Run one Orthanc command against Palantir Foundry and return its foundry-agent-v1 JSON envelope. Always runs with --agent --non-interactive and the configured profile. ' +
      'Writes are plan-first: this tool never adds --apply or --yes. Without --apply a mutation prints its plan and changes nothing. ' +
      'A call that includes --apply is a Foundry write and is refused unless operator_approved is true, which you set only after the user confirms that exact plan. ' +
      'Credential, token-revealing, secret-on-stdin, profile-changing, self-update and interactive commands are refused. Large outputs are cut and saved to a file.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: "Full command path from orthanc_help, e.g. 'folder get'." },
        args: { type: 'array', items: { type: 'string' }, description: 'Positionals first, then exact flags from the command schema. Do not add --agent or --non-interactive.' },
        timeout_seconds: { type: 'integer', minimum: 1, maximum: MAX_TIMEOUT_S, description: `Process timeout (default ${DEFAULT_TIMEOUT_S}, max ${MAX_TIMEOUT_S}). If args include --timeout or --timeout-seconds, the server raises this to that value plus 30 s, for example aip-agents sessions continue.` },
        operator_approved: { type: 'boolean', description: 'Required for every Foundry write (--apply, and any call the manifest marks for operator approval). Set true only after the user explicitly approved this exact plan. The tool never adds --apply or --yes.' },
      },
      required: ['command'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true, openWorldHint: true },
  },
  {
    name: 'orthanc_status',
    description: 'Check the Orthanc setup: binary path and version, stored profiles, the active profile, and whether its Foundry credentials work. Never returns a token.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
]

async function orthancHelp({ group, command, query } = {}) {
  const m = await manifest()
  const visible = m.commands.filter(c => !c.hidden)
  const brief = c => ({ path: c.path, kind: c.kind, description: c.description, ...(refusal(c) ? { mcp_refused: true } : {}) })
  if (command) {
    const c = findCommand(m, command)
    if (!c) {
      const near = visible.filter(x => x.path.includes(command.trim().split(/\s+/).pop())).slice(0, 15).map(x => x.path)
      return textResult({ error: `No command '${command}'.`, did_you_mean: near }, true)
    }
    const r = refusal(c)
    return textResult({ ...c, ...(r ? { mcp_refused: r } : {}), usage_note: 'Pass positionals first, then flags, in orthanc_cli args. The tool adds --agent, --non-interactive and --profile.' })
  }
  if (group) {
    const g = m.groups?.find(x => x.path === group.trim())
    const cmds = visible.filter(c => c.path === group.trim() || c.path.startsWith(group.trim() + ' '))
    if (!g && cmds.length === 0) return textResult({ error: `No group '${group}'.`, groups: m.groups?.map(x => x.path) }, true)
    return textResult({ group: g ?? { path: group }, commands: cmds.map(brief) })
  }
  if (query) {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
    const scored = visible
      .map(c => {
        const p = c.path.toLowerCase()
        const d = (c.description ?? '').toLowerCase()
        let s = 0
        for (const t of terms) s += (p.includes(t) ? 3 : 0) + (d.includes(t) ? 1 : 0)
        return [s, c]
      })
      .filter(([s]) => s > 0)
      .sort((a, b) => b[0] - a[0])
      .slice(0, 40)
    return textResult({ query, matches: scored.map(([, c]) => brief(c)) })
  }
  const counts = {}
  for (const c of visible) {
    const g = c.path.split(' ')[0]
    counts[g] = (counts[g] ?? 0) + 1
  }
  return textResult({
    orthanc: m.name,
    commands: visible.length,
    groups: (m.groups ?? []).map(g => ({ path: g.path, description: g.description, commands: counts[g.path] ?? 0 })),
    contract: { error_types: m.contract?.error_types, exit_codes: m.contract?.exit_codes },
    next: "Call orthanc_help with group, command or query, then orthanc_cli.",
  })
}


const DURATION_FLAGS = ['--timeout', '--timeout-seconds', '--publish-grace', '--readback-timeout']
// These commands block until their own deadline even when the caller omits the flag.
const ALWAYS_WAIT = new Set(['sql wait', 'sql export', 'repository checks wait'])

function flagSpecs(cmd) {
  const map = new Map()
  for (const a of cmd?.args ?? []) if (a.flag) map.set(a.flag, a)
  return map
}

function passedNumber(args, flag) {
  for (let i = 0; i < (args ?? []).length; i++) {
    const a = args[i]
    const eq = a.indexOf('=')
    const name = eq === -1 ? a : a.slice(0, eq)
    if (name !== flag) continue
    const raw = eq === -1 ? args[i + 1] : a.slice(eq + 1)
    const n = Number.parseInt(raw ?? '', 10)
    if (Number.isFinite(n) && n > 0) return n
  }
  return 0
}

function hasFlag(args, flag) {
  return (args ?? []).some(a => a === flag || a.startsWith(`${flag}=`))
}

function defaultSeconds(spec) {
  const n = Number.parseInt(spec?.default ?? '', 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Raise the process timer so it outlives Orthanc's own wait, plus a short margin. */
function processTimeoutSeconds(cmd, args, explicit) {
  const specs = flagSpecs(cmd)
  let needed = 0
  for (const flag of DURATION_FLAGS) needed += passedNumber(args, flag)
  const wait = specs.get('--wait')
  if (wait && wait.takes_value === false && hasFlag(args, '--wait')) {
    const sibling = DURATION_FLAGS.some(f => specs.has(f))
    if (sibling) {
      for (const flag of DURATION_FLAGS) {
        if (passedNumber(args, flag)) continue
        needed += defaultSeconds(specs.get(flag))
      }
    } else {
      const mins = /(\d+(?:\.\d+)?)\s*minutes/i.exec(wait.help ?? '')
      needed += mins ? Math.round(Number.parseFloat(mins[1]) * 60) : 900
    }
  } else if (wait && wait.takes_value !== false) {
    needed += passedNumber(args, '--wait')
  }
  if (ALWAYS_WAIT.has(cmd?.path)) {
    for (const flag of ['--timeout', '--timeout-seconds', '--publish-grace']) {
      if (passedNumber(args, flag)) continue
      needed += defaultSeconds(specs.get(flag))
    }
  }
  if (needed) needed += 30
  const asked = Number.isInteger(explicit) ? explicit : DEFAULT_TIMEOUT_S
  return Math.min(MAX_TIMEOUT_S, Math.max(1, asked, needed))
}

function authHint(env) {
  const types = new Set((env?.errors ?? []).map(e => e?.type))
  if (types.has('configuration-error') || types.has('profile-error')) {
    return 'No usable Foundry profile on this computer. The operator runs `orthanc onboarding` in their own terminal, or `orthanc auth store --profile NAME --host HOST` with the token on stdin. Never paste a token into chat. Then run orthanc_status.'
  }
  if (types.has('authentication-error')) {
    return 'Foundry rejected the stored token. The operator re-runs `orthanc auth store` in their own terminal. Never paste a token into chat. Then run orthanc_status.'
  }
  return null
}

function attachAuthHint(raw) {
  const env = parseEnvelope(typeof raw === 'string' ? raw.trim() : '')
  if (!env) return raw
  const hint = authHint(env)
  if (!hint) return raw
  const meta = env.meta && typeof env.meta === 'object' ? env.meta : {}
  env.meta = { ...meta, hint }
  return JSON.stringify(env)
}

async function orthancCli({ command, args = [], timeout_seconds, operator_approved } = {}) {
  if (typeof command !== 'string' || !command.trim()) return textResult(errorEnvelope('usage-error', 'command is required'), true)
  if (!Array.isArray(args) || args.some(a => typeof a !== 'string')) return textResult(errorEnvelope('usage-error', 'args must be an array of strings'), true)
  let m
  try {
    m = await manifest()
  } catch (err) {
    return textResult(errorEnvelope('orthanc-unavailable', `${err.message}. Install: curl -fsSL https://github.com/zaycruz/orthanc/releases/latest/download/install.sh | sh (or set ORTHANC_BIN).`), true)
  }
  const cmd = findCommand(m, command)
  if (!cmd) return textResult(errorEnvelope('unknown-command', `'${command}' is not in the Orthanc manifest. Use orthanc_help to find the command path.`), true)
  const r = refusal(cmd)
  if (r) return textResult(errorEnvelope(r.type, r.message, { command: cmd.path }), true)

  const cleaned = args.filter(a => a !== '--agent' && a !== '--non-interactive')
  const flags = flagSet(cleaned)
  const secretArg = stdinSecretArg(cmd, flags)
  if (secretArg) {
    return textResult(errorEnvelope('secret-stdin-denied', `'${cmd.path}' reads a secret from stdin (${secretArg}). orthanc_cli closes stdin and never accepts a token or other secret. The operator runs this in their own terminal.`, { command: cmd.path }), true)
  }
  if (argsContainSecret(cleaned)) {
    return textResult(errorEnvelope('secret-in-arguments-denied', 'Refusing to pass a token or other secret on the command line. Orthanc reads tokens from its own credential store or from the operator\'s terminal, never from tool arguments.', { command: cmd.path }), true)
  }
  const blocked = writeBlocked(cmd, flags, operator_approved)
  if (blocked) return textResult(errorEnvelope('operator-approval-required', blocked, { command: cmd.path }), true)
  const profile = setting('FOUNDRY_PROFILE')
  const hasProfile = flags.has('--profile')
  const argv = ['--agent', '--non-interactive', ...(profile && !hasProfile ? ['--profile', profile] : []), ...cmd.path.split(' '), ...cleaned]
  const timeoutS = processTimeoutSeconds(cmd, cleaned, Number.isInteger(timeout_seconds) ? timeout_seconds : undefined)
  const res = await run(argv, timeoutS * 1000)
  if (res.spawnError) return textResult(errorEnvelope('orthanc-unavailable', `${res.spawnError}. Install: curl -fsSL https://github.com/zaycruz/orthanc/releases/latest/download/install.sh | sh (or set ORTHANC_BIN).`), true)
  const applying = flags.has('--apply')
  if (res.timedOut) {
    return textResult(errorEnvelope('timeout', `'${cmd.path}' was stopped after ${timeoutS} s.${applying && cmd.kind === 'mutation' ? ' This was an --apply write: its outcome is unknown. Read the resource back before retrying.' : ''}`, { command: cmd.path, partial_stdout_chars: res.stdout.length }), true)
  }
  const raw = res.stdout.trim()
  const out = raw ? attachAuthHint(raw) : errorEnvelope('unexpected-shape', redact(res.stderr.trim()).slice(0, 4000) || `orthanc exited ${res.code} with no output`, { exit_code: res.code })
  const text = typeof out === 'string' ? boundedEnvelope(out, cmd.path) : JSON.stringify(out, null, 2)
  return textResult(text, res.code !== 0)
}


/** Pull Foundry errorName / sourceIp out of a nested API error, never a token. */
function blockedDetails(err) {
  const out = {}
  const walk = v => {
    if (!v || typeof v !== 'object') return
    if (typeof v.errorName === 'string') out.foundry_error = v.errorName
    if (typeof v.errorCode === 'string' && !out.foundry_error) out.foundry_error = v.errorCode
    const p = v.parameters
    if (p && typeof p === 'object') {
      if (typeof p.sourceIp === 'string') out.source_ip = p.sourceIp
      if (typeof p.targetDomain === 'string') out.target_domain = p.targetDomain
    }
    for (const x of Object.values(v)) if (x && typeof x === 'object') walk(x)
  }
  walk(err)
  return out
}

async function orthancStatus() {
  const bin = resolveBin()
  const status = { binary: bin, installed: false }
  const v = await run(['--agent', '--non-interactive', 'version'], 30_000)
  if (v.spawnError) {
    return textResult({ ...status, installed: false, error: v.spawnError, fix: 'Orthanc is not installed on this computer (or ORTHANC_BIN is wrong). Install the official binary: curl -fsSL https://github.com/zaycruz/orthanc/releases/latest/download/install.sh | sh   then put ~/.local/bin on PATH, or set the ORTHANC_BIN plugin variable. The plugin does not bundle orthanc.' }, true)
  }
  status.installed = true
  status.version = parseEnvelope(v.stdout)?.data?.version ?? v.stdout.trim()
  const list = parseEnvelope((await run(['--agent', '--non-interactive', 'configure', 'list'], 30_000)).stdout ?? '')
  const profiles = Array.isArray(list?.data?.profiles) ? list.data.profiles : []
  status.profiles = profiles.map(p => (typeof p === 'string' ? { name: p } : { name: p.name, host: p.host, auth_type: p.auth_type ?? p.auth, read_only: p.read_only }))
  status.default_profile = list?.data?.default ?? null
  const configured = setting('FOUNDRY_PROFILE')
  status.active_profile = configured ?? status.default_profile
  status.active_profile_source = configured ? 'FOUNDRY_PROFILE' : status.default_profile ? 'orthanc default' : 'none (environment FOUNDRY_HOST/FOUNDRY_TOKEN if set)'
  status.credentials_stored = profiles.length > 0 || Boolean(process.env.FOUNDRY_TOKEN)
  status.env = { FOUNDRY_HOST_set: Boolean(process.env.FOUNDRY_HOST), FOUNDRY_TOKEN_set: Boolean(process.env.FOUNDRY_TOKEN) }
  const verify = await run(['--agent', '--non-interactive', ...(configured ? ['--profile', configured] : []), 'verify'], 45_000)
  const env = parseEnvelope(verify.stdout ?? '')
  if (verify.timedOut) {
    status.authenticated = false
    status.auth_error = { type: 'timeout', message: 'verify did not finish in 45 s' }
  } else if (env && env.errors?.length === 0 && verify.code === 0) {
    status.authenticated = true
    status.verify = JSON.parse(redact(JSON.stringify(env.data)))
  } else {
    status.authenticated = false
    const err = env?.errors?.[0]
    const authError = err
      ? { type: err.type, message: redact(err.message ?? ''), ...blockedDetails(err) }
      : { type: 'unknown', message: redact((verify.stderr || verify.stdout || '').slice(0, 500)) }
    status.auth_error = authError
    const missing = !status.credentials_stored || authError.type === 'configuration-error' || authError.type === 'authentication-error' || authError.type === 'profile-error'
    const blocked = authError.foundry_error === 'Filter:RequestBlocked' || (authError.type === 'authorization-error' && status.credentials_stored)
    if (blocked) {
      const ip = authError.source_ip ? ` This machine reached Foundry as ${authError.source_ip}.` : ''
      status.fix = `Foundry blocked the request (${authError.foundry_error || authError.type}). The profile is stored; this is usually an IP allowlist, enrollment, or VPN requirement, not a missing token.${ip} Allow this egress IP on the stack, or run Orthanc from an enrolled network. Re-running onboarding will not fix a RequestBlocked error.`
    } else if (missing) {
      status.fix = 'Not logged in to Foundry on this computer. The operator stores a token in their own terminal: orthanc onboarding   (or: orthanc auth store --profile NAME --host HOST, token on stdin). Never paste a token into chat.'
    }
  }
  return textResult(redact(JSON.stringify(status, null, 2)))
}

const HANDLERS = { orthanc_help: orthancHelp, orthanc_cli: orthancCli, orthanc_status: orthancStatus }

// ---------- JSON-RPC over stdio ----------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

async function handle(msg) {
  const { id, method, params } = msg
  const isRequest = id !== undefined && id !== null
  try {
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion
        return isRequest && send({ jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: 'Palantir Foundry through the Orthanc CLI. Discover with orthanc_help, run with orthanc_cli (plan first; --apply only after the user agrees), check setup with orthanc_status.' } })
      }
      case 'ping':
        return isRequest && send({ jsonrpc: '2.0', id, result: {} })
      case 'tools/list':
        return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
      case 'tools/call': {
        const fn = HANDLERS[params?.name]
        if (!fn) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } })
        const result = await fn(params?.arguments ?? {})
        return send({ jsonrpc: '2.0', id, result })
      }
      default:
        if (isRequest) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
    }
  } catch (err) {
    if (isRequest) {
      if (method === 'tools/call') send({ jsonrpc: '2.0', id, result: textResult({ error: String(err?.message ?? err) }, true) })
      else send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message ?? err) } })
    }
  }
}

const pending = new Set()
const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  }
  for (const m of Array.isArray(msg) ? msg : [msg]) {
    const p = handle(m).finally(() => pending.delete(p))
    pending.add(p)
  }
})
// Finish in-flight calls before exiting when the client closes stdin.
rl.on('close', () => Promise.allSettled([...pending]).then(() => process.exit(0)))
