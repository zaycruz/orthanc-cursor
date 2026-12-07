// Starts the MCP server over stdio and exercises each tool. No credentials needed.
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// Simulate a client that left optional plugin variables unexpanded.
const env = { ...process.env, ORTHANC_BIN: process.env.ORTHANC_BIN ?? '${ORTHANC_BIN}', FOUNDRY_PROFILE: process.env.FOUNDRY_PROFILE ?? '${FOUNDRY_PROFILE}', ORTHANC_MCP_MAX_CHARS: '6000' }
const srv = spawn('node', [join(root, 'mcp/server.mjs')], { env, stdio: ['pipe', 'pipe', 'inherit'] })
let buf = ''
const waiters = new Map()
srv.stdout.on('data', d => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    const msg = JSON.parse(line)
    waiters.get(msg.id)?.(msg); waiters.delete(msg.id)
  }
})
let nextId = 1
const rpc = (method, params) => new Promise(res => { const id = nextId++; waiters.set(id, res); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
const call = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); return { isError: r.result.isError, body: r.result.content[0].text } }
let failures = 0
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `\n      ${detail}` : ''}`); if (!ok) failures++ }
const j = s => { try { return JSON.parse(s) } catch { return null } }

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } })
check('initialize', init.result?.serverInfo?.name === 'orthanc', `protocol ${init.result?.protocolVersion}, server ${JSON.stringify(init.result?.serverInfo)}`)
{
  const manifestVersion = JSON.parse(readFileSync(join(root, '.cursor-plugin/plugin.json'), 'utf8')).version
  check('server version matches plugin.json', init.result?.serverInfo?.version === manifestVersion, `${init.result?.serverInfo?.version} vs ${manifestVersion}`)
}
srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

const list = await rpc('tools/list', {})
const names = list.result.tools.map(t => t.name)
check('tools/list', ['orthanc_help', 'orthanc_cli', 'orthanc_status'].every(n => names.includes(n)), names.join(', '))

let r = await call('orthanc_help', {})
let b = j(r.body)
check('orthanc_help groups', !r.isError && b.groups.length > 40 && b.commands >= 570, `${b.commands} commands, ${b.groups.length} groups; first: ${b.groups.slice(0, 4).map(g => `${g.path}(${g.commands})`).join(', ')}`)

r = await call('orthanc_help', { group: 'folder' }); b = j(r.body)
check('orthanc_help group=folder', !r.isError && b.commands.length > 0, b.commands.map(c => `${c.path} [${c.kind}]`).join(', '))

r = await call('orthanc_help', { command: 'dataset preview' }); b = j(r.body)
check('orthanc_help command=dataset preview', !r.isError && b.path === 'dataset preview', `kind=${b.kind} auth=${b.auth} args=${b.args.map(a => a.flag ?? a.name).join(' ')}`)

r = await call('orthanc_help', { query: 'object search ontology' }); b = j(r.body)
check('orthanc_help query', !r.isError && b.matches.length > 0, b.matches.slice(0, 5).map(m => m.path).join(', '))

r = await call('orthanc_help', { group: 'aip-agents' }); b = j(r.body)
check('orthanc_help group=aip-agents (0.7.19 surface)', !r.isError && b.commands.some(c => c.path === 'aip-agents sessions continue') && b.commands.length >= 15, b.commands.map(c => c.path).join(', '))

r = await call('orthanc_help', { command: 'compute auth get' }); b = j(r.body)
check('compute auth get is allowed (no secrets)', !r.isError && b.path === 'compute auth get' && !b.mcp_refused)

r = await call('orthanc_help', { command: 'compute env get' }); b = j(r.body)
check('compute env get still refused', b.mcp_refused?.type === 'token-revealing-command-denied')

r = await call('orthanc_cli', { command: 'language-models config' }); b = j(r.body)
check('orthanc_cli accepts language-models config', b?.schema_version === 'foundry-agent-v1' && b?.meta?.not_run !== true, (r.body || '').replace(/\s+/g, ' ').slice(0, 300))

r = await call('orthanc_help', { command: 'compute auth set' }); b = j(r.body)
check('compute auth set is allowed and has no operator_approval marker', !r.isError && b.path === 'compute auth set' && !b.mcp_refused && !b.operator_approval, `refused=${JSON.stringify(b.mcp_refused)} approval=${JSON.stringify(b.operator_approval)}`)

r = await call('orthanc_help', { command: 'auth store' }); b = j(r.body)
check('orthanc_help flags refused commands', b.mcp_refused?.type === 'credential-command-denied')

r = await call('orthanc_status', {}); b = j(r.body)
check('orthanc_status without credentials', !r.isError && b.installed && b.authenticated === false && /orthanc onboarding/.test(b.fix ?? '') && !/token":\s*"[^"]{8,}/.test(r.body) && !/eyJ[A-Za-z0-9_-]{10,}\./.test(r.body), r.body.replace(/\s+/g, ' ').slice(0, 600))

for (const [cmd, args] of [['auth store', ['--profile', 'x']], ['onboarding', []], ['repository git-credential', ['get']], ['compute env get', []], ['configure set-default', ['x']], ['update', ['--apply']], ['shell', []], ['nope nope', []]]) {
  r = await call('orthanc_cli', { command: cmd, args }); b = j(r.body)
  check(`orthanc_cli refuses '${cmd}'`, r.isError && b.meta?.not_run === true, `${b.errors[0].type}: ${b.errors[0].message.slice(0, 110)}`)
}

r = await call('orthanc_cli', { command: 'solution-design delete', args: ['ri.x', '--apply', '--yes'] }); b = j(r.body)
check('orthanc_cli requires operator_approved for marked --apply --yes', r.isError && b.errors[0].type === 'operator-approval-required', b.errors[0].message.slice(0, 160))

r = await call('orthanc_cli', { command: 'folder get', args: ['ri.compass.main.folder.00000000-0000-0000-0000-000000000000'] }); b = j(r.body)
check('logged-out read keeps the envelope and names onboarding', r.isError && b.schema_version === 'foundry-agent-v1' && !b.meta?.not_run && (b.errors?.[0]?.type !== 'configuration-error' || /orthanc onboarding/.test(b.meta?.hint ?? '')), r.body.replace(/\s+/g, ' '))

r = await call('orthanc_cli', { command: 'folder create', args: ['q3-docs', '--parent-folder', 'ri.compass.main.folder.00000000-0000-0000-0000-000000000000'] }); b = j(r.body)
check('folder create without --apply is a plan', !r.isError && b.data?.mode === 'plan' && b.meta?.not_run !== true, r.body.replace(/\s+/g, ' ').slice(0, 300))

r = await call('orthanc_cli', { command: 'folder create', args: ['q3-docs', '--parent-folder', 'ri.compass.main.folder.00000000-0000-0000-0000-000000000000', '--apply'] }); b = j(r.body)
check('folder create --apply without confirm is refused', r.isError && b.meta?.not_run === true && b.errors?.[0]?.type === 'operator-approval-required', b.errors?.[0]?.message?.slice(0, 180))

r = await call('orthanc_cli', { command: 'version', args: [] }); b = j(r.body)
check('orthanc_cli local command succeeds', !r.isError && b.data?.version, r.body.replace(/\s+/g, ' '))

r = await call('orthanc_cli', { command: 'capabilities', args: [] }); b = j(r.body)
check('orthanc_cli truncates large output to a file', b.truncated === true && b.full_output_file, `full_output_chars=${b.full_output_chars} file=${b.full_output_file} returned=${r.body.length} chars`)

srv.stdin.end()
await new Promise(res => srv.on('close', res))
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED')
process.exit(failures ? 1 : 0)
