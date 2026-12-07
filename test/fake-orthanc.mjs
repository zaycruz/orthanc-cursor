#!/usr/bin/env node
// Stand-in for the orthanc binary. Records argv and prints foundry-agent-v1 envelopes.
// Never a real Foundry call. Sleeps only when a test passes --sleep <seconds>.
import { appendFileSync } from 'node:fs'

const argv = process.argv.slice(2)
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify(argv) + '\n')

const sleepFlag = argv.indexOf('--sleep')
if (sleepFlag >= 0) {
  const seconds = Number.parseInt(argv[sleepFlag + 1] ?? '0', 10)
  if (seconds > 0) await new Promise(resolve => setTimeout(resolve, seconds * 1000))
}

const commands = [
  { path: 'folder create', kind: 'mutation', description: 'Create a folder', args: [
    { name: 'name', kind: 'positional', takes_value: true },
    { flag: '--parent-folder', kind: 'option', takes_value: true },
    { flag: '--apply', kind: 'option', takes_value: false, help: 'Send the change to Foundry' },
  ] },
  { path: 'solution-design delete', kind: 'mutation', description: 'Delete a diagram', operator_approval: { when_all_flags: ['--apply', '--yes'] }, operator_approval_scope: 'always', args: [
    { flag: '--apply', kind: 'option', takes_value: false },
    { flag: '--yes', kind: 'option', takes_value: false },
  ] },
  { path: 'auth store', kind: 'local', description: 'Store a token from stdin', credential_store: 'secret-service-or-file', input: 'token-on-stdin', args: [
    { flag: '--token-stdin', kind: 'option', takes_value: false, help: 'Read the bearer token from stdin' },
  ] },
  { path: 'repository git-credential', kind: 'read-only', description: 'Print the profile token', args: [] },
  { path: 'compute env get', kind: 'read-only', description: 'Write a secret environment value', args: [] },
  { path: 'connectivity source secret set', kind: 'mutation', description: 'Set a source secret', args: [
    { name: 'name', kind: 'positional', help: 'Name of a secret. The value comes only from stdin' },
    { flag: '--apply', kind: 'option', takes_value: false },
  ] },
  { path: 'connectivity source create-s3', kind: 'mutation', description: 'Create an S3 source', args: [
    { flag: '--access-key-id', kind: 'option', takes_value: true, help: 'AWS access key ID; the secret comes from --secret-access-key-env or --secret-access-key-stdin' },
    { flag: '--secret-access-key-stdin', kind: 'option', takes_value: false, help: 'Read the AWS secret access key from the first line of stdin' },
    { flag: '--apply', kind: 'option', takes_value: false },
  ] },
  { path: 'configure set-default', kind: 'local', description: 'Select the default profile', args: [] },
  { path: 'configure list', kind: 'local', description: 'List profiles', args: [] },
  { path: 'update', kind: 'mutation', description: 'Replace this binary', mutation_risk: 'replaces-binary', args: [{ flag: '--apply', kind: 'option', takes_value: false }] },
  { path: 'shell', kind: 'local', description: 'Interactive shell', hidden: true, args: [] },
  { path: 'version', kind: 'local', description: 'Print the version', args: [] },
  { path: 'waiter', kind: 'read-only', description: 'Wait when asked', args: [
    { flag: '--timeout', kind: 'option', takes_value: true, default: '10' },
    { flag: '--sleep', kind: 'option', takes_value: true },
  ] },
  { path: 'quick', kind: 'read-only', description: 'Returns immediately unless told to sleep', args: [
    { flag: '--sleep', kind: 'option', takes_value: true },
  ] },
  { path: 'longwait', kind: 'read-only', description: 'Boolean wait with no numeric sibling', args: [
    { flag: '--wait', kind: 'option', takes_value: false, help: 'Wait until the version is finalized (up to 15 minutes)' },
    { flag: '--sleep', kind: 'option', takes_value: true },
  ] },
  { path: 'repository checks wait', kind: 'read-only', description: 'Wait for checks', args: [
    { flag: '--timeout', kind: 'option', takes_value: true, default: '10' },
    { flag: '--publish-grace', kind: 'option', takes_value: true, default: '5' },
    { flag: '--sleep', kind: 'option', takes_value: true },
  ] },
]

function send(data, errors = [], code = 0) {
  process.stdout.write(JSON.stringify({
    schema_version: 'foundry-agent-v1',
    data,
    errors,
    warnings: [],
    pagination: null,
    meta: { source: 'fake-orthanc' },
  }))
  process.exit(code)
}

function commandPath(args) {
  const parts = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--agent' || a === '--non-interactive') continue
    if (a === '--profile') { i++; continue }
    if (a.startsWith('-')) break
    parts.push(a)
  }
  return parts.join(' ')
}

const head = commandPath(argv)

if (head === 'agent-manifest') {
  send({ name: 'orthanc', commands, groups: [{ path: 'folder', description: 'Folders' }], contract: {} })
}
if (head === 'version') {
  send({
    version: '9.9.9-fake',
    leaked: process.env.FOUNDRY_TOKEN ?? null,
    bearer: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.signatureextra',
    pw: 'password=hunter2secret',
  })
}
if (head === 'configure list') send({ profiles: [], default: null })
if (head === 'verify') {
  send(
    { leaked: process.env.FOUNDRY_TOKEN ?? null },
    [{ type: 'configuration-error', message: `configuration error: FOUNDRY_HOST is not set (${process.env.FOUNDRY_TOKEN ?? ''})` }],
    1,
  )
}

send({
  argv,
  mode: argv.includes('--apply') ? 'applied' : 'plan',
  leaked: process.env.FOUNDRY_TOKEN ?? null,
})
