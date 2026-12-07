// Policy tests against a fake orthanc. No Foundry stack and no real binary required.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const fake = join(root, 'test/fake-orthanc.mjs')
const TOKEN = 'test-token-value-do-not-leak-0123456789'
const dir = mkdtempSync(join(tmpdir(), 'orthanc-mcp-'))
const log = join(dir, 'argv.log')

function start(extraEnv) {
  const env = {
    ...process.env,
    ORTHANC_BIN: fake,
    FOUNDRY_PROFILE: 'sandbox',
    FOUNDRY_TOKEN: TOKEN,
    FAKE_LOG: log,
    ...extraEnv,
  }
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
  const rpc = (method, params) => new Promise(res => {
    const id = nextId++
    waiters.set(id, res)
    srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const call = async (name, args) => {
    const r = await rpc('tools/call', { name, arguments: args })
    return { isError: r.result.isError, body: r.result.content[0].text }
  }
  return { srv, rpc, call }
}

const logged = () => {
  try { return readFileSync(log, 'utf8') } catch { return '' }
}
const argvLines = () => logged().trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
const j = s => { try { return JSON.parse(s) } catch { return null } }

let failures = 0
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `\n      ${detail}` : ''}`)
  if (!ok) failures++
}

const { srv, rpc, call } = start()
const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'policy', version: '0' } })
check('initialize', init.result?.serverInfo?.name === 'orthanc')

let r = await call('orthanc_cli', { command: 'folder create', args: ['q3-docs', '--parent-folder', 'ri.compass.main.folder.00000000-0000-0000-0000-000000000000'] })
let b = j(r.body)
const planLine = logged().trim().split('\n').filter(Boolean).at(-1)
const planArgv = JSON.parse(planLine)
check('plan does not add --apply', !r.isError && b.data?.mode === 'plan' && !planArgv.includes('--apply'), planArgv.join(' '))
check('plan adds agent flags and profile, not the token', planArgv[0] === '--agent' && planArgv.includes('--non-interactive') && planArgv.includes('--profile') && planArgv.includes('sandbox') && !planArgv.includes(TOKEN))

const beforeWrite = argvLines().length
r = await call('orthanc_cli', { command: 'folder create', args: ['q3-docs', '--parent-folder', 'ri.compass.main.folder.00000000-0000-0000-0000-000000000000', '--apply'] })
b = j(r.body)
check('write without confirm is refused and not executed', r.isError && b.errors?.[0]?.type === 'operator-approval-required' && b.meta?.not_run === true && argvLines().length === beforeWrite && argvLines().every(a => !a.includes('--apply')), b.errors?.[0]?.message)

r = await call('orthanc_cli', { command: 'folder create', args: ['q3-docs', '--parent-folder', 'ri.compass.main.folder.00000000-0000-0000-0000-000000000000', '--apply'], operator_approved: true })
b = j(r.body)
const applied = argvLines().at(-1)
check('confirmed write is executed with the caller\'s --apply once', !r.isError && b.data?.mode === 'applied' && applied.filter(a => a === '--apply').length === 1 && !applied.includes('--yes'), applied.join(' '))

r = await call('orthanc_cli', { command: 'solution-design delete', args: ['ri.x', '--apply', '--yes'] })
b = j(r.body)
check('manifest-marked write is still refused', r.isError && b.errors?.[0]?.type === 'operator-approval-required' && /manifest marks/.test(b.errors[0].message))

r = await call('orthanc_cli', { command: 'connectivity source secret set', args: ['ri.source', 'apiKey', '--apply'], operator_approved: true })
b = j(r.body)
check('secret-from-stdin command is refused even with confirm', r.isError && b.errors?.[0]?.type === 'secret-stdin-denied' && b.meta?.not_run === true)

r = await call('orthanc_cli', { command: 'connectivity source create-s3', args: ['bucket', '--access-key-id', 'test-access-key'] })
b = j(r.body)
check('create-s3 plan is allowed without the stdin secret flag', !r.isError && b.data?.mode === 'plan' && b.meta?.not_run !== true)

r = await call('orthanc_cli', { command: 'connectivity source create-s3', args: ['bucket', '--secret-access-key-stdin', '--apply'], operator_approved: true })
b = j(r.body)
check('create-s3 stdin secret flag is refused', r.isError && b.errors?.[0]?.type === 'secret-stdin-denied')

r = await call('orthanc_cli', { command: 'folder create', args: ['q3-docs', '--parent-folder', TOKEN] })
b = j(r.body)
check('token in arguments is refused and not forwarded', r.isError && b.errors?.[0]?.type === 'secret-in-arguments-denied' && !logged().includes(TOKEN))

for (const cmd of ['auth store', 'repository git-credential', 'compute env get', 'configure set-default', 'update', 'shell']) {
  r = await call('orthanc_cli', { command: cmd, args: [] })
  b = j(r.body)
  check(`refuses ${cmd}`, r.isError && b.meta?.not_run === true, b.errors?.[0]?.type)
}

r = await call('orthanc_cli', { command: 'version' })
check('output redacts env token, bearer, jwt, and password', !r.body.includes(TOKEN) && !r.body.includes('hunter2secret') && !r.body.includes('eyJzdWIiOiJ0ZXN0In0') && r.body.includes('[REDACTED]'), r.body.slice(0, 400))

r = await call('orthanc_status', {})
b = j(r.body)
check('status when not logged in is explicit and has no token', !r.isError && b.installed === true && b.authenticated === false && /orthanc onboarding/.test(b.fix ?? '') && !r.body.includes(TOKEN), (b.fix ?? r.body).slice(0, 240))

r = await call('orthanc_cli', { command: 'waiter', args: ['--timeout', '4', '--sleep', '2'], timeout_seconds: 1 })
b = j(r.body)
check('explicit --timeout raises the process timer', !r.isError && b.data?.mode === 'plan', b.errors?.[0]?.type)

r = await call('orthanc_cli', { command: 'longwait', args: ['--wait', '--sleep', '2'], timeout_seconds: 1 })
b = j(r.body)
check('boolean --wait uses the documented minute budget', !r.isError && b.data?.mode === 'plan', b.errors?.[0]?.type)

r = await call('orthanc_cli', { command: 'repository checks wait', args: ['--sleep', '2'], timeout_seconds: 1 })
b = j(r.body)
check('checks wait uses its default timeout', !r.isError && b.data?.mode === 'plan', b.errors?.[0]?.type)

r = await call('orthanc_cli', { command: 'quick', args: ['--sleep', '3'], timeout_seconds: 1 })
b = j(r.body)
check('a short timeout still fires when the command does not wait', r.isError && b.errors?.[0]?.type === 'timeout')

srv.stdin.end()
await new Promise(resolve => srv.on('close', resolve))

const missing = start({ ORTHANC_BIN: join(dir, 'missing-orthanc'), FOUNDRY_TOKEN: TOKEN })
r = await missing.call('orthanc_status', {})
b = j(r.body)
check('missing binary is installed:false and names the installer', r.isError && b.installed === false && /not found|not installed/i.test(`${b.error} ${b.fix}`) && /install\.sh/.test(b.fix ?? '') && !r.body.includes(TOKEN), `${b.error} | ${b.fix}`)
r = await missing.call('orthanc_cli', { command: 'version' })
b = j(r.body)
check('missing binary on orthanc_cli is orthanc-unavailable', r.isError && b.errors?.[0]?.type === 'orthanc-unavailable' && /install\.sh/.test(b.errors[0].message) && !r.body.includes(TOKEN))
missing.srv.stdin.end()
await new Promise(resolve => missing.srv.on('close', resolve))

rmSync(dir, { recursive: true, force: true })
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED')
process.exit(failures ? 1 : 0)
