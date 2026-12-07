#!/usr/bin/env python3
"""Marketplace-readiness checks for this plugin, pass/fail by section. Stdlib only.

Checks what the Cursor plugin docs state (manifest, paths, components, frontmatter,
variables) plus the repo's own policy (no token variable, README sections, no bundled binary).
Things the docs do not define (logo size, category values, minClientVersions values) are
only sanity-checked, and are listed as UNVERIFIED at the end.
"""
import json, re, subprocess, sys
from pathlib import Path
from xml.etree import ElementTree

root = Path(__file__).resolve().parent.parent
sections = {}
cur = None

def section(name):
    global cur
    cur = sections.setdefault(name, [])

def check(ok, msg):
    cur.append((bool(ok), msg))

def rel(p): return str(p.relative_to(root))

# ---------- 1. Manifest ----------
section('1. Manifest')
mf = root / '.cursor-plugin/plugin.json'
check(mf.is_file(), '.cursor-plugin/plugin.json exists')
try:
    m = json.loads(mf.read_text()); check(True, 'parses as JSON')
except Exception as e:
    m = {}; check(False, f'parses as JSON ({e})')
KNOWN = {'name','displayName','version','minClientVersions','description','author','publisher','homepage','repository','license','logo','keywords','category','tags','rules','agents','skills','commands','hooks','mcpServers','variables'}
check(not (set(m) - KNOWN), f'no unknown top-level fields {sorted(set(m) - KNOWN) or ""}')
check(re.fullmatch(r'[a-z0-9]([a-z0-9.-]*[a-z0-9])?', m.get('name', '')) is not None, f"name is kebab-case ({m.get('name')})")
check(bool(m.get('displayName')), 'displayName set')
check(re.fullmatch(r'\d+\.\d+\.\d+', m.get('version', '')) is not None, f"version is semver ({m.get('version')})")
d = m.get('description', '')
check(20 <= len(d) <= 300, f'description is coherent and brief ({len(d)} chars)')
check(isinstance(m.get('author'), dict) and m['author'].get('name'), 'author.name set')
check(m.get('license') == 'MIT', f"license is MIT ({m.get('license')})")
lic = root / 'LICENSE'
check(lic.is_file() and 'MIT License' in lic.read_text()[:200], 'LICENSE file is MIT')
check(m.get('homepage', '').startswith('https://'), 'homepage is https')
check(re.fullmatch(r'https://github\.com/[\w.-]+/[\w.-]+', m.get('repository', '')) is not None, 'repository is a github URL')
if not (root / '.git').exists():
    check(True, 'git origin check skipped (not a git checkout)')
else:
  try:
    raw = subprocess.run(['git', '-C', str(root), 'remote', 'get-url', 'origin'], capture_output=True, text=True).stdout.strip().removesuffix('.git')
    origin = re.sub(r'://[^/@\s]+@', '://', raw)
    check(origin == m.get('repository'), f'repository matches git origin ({origin})')
  except Exception:
    check(False, 'git origin readable')
check(isinstance(m.get('keywords'), list) and m['keywords'] and isinstance(m.get('tags'), list), 'keywords and tags are lists')
check(isinstance(m.get('category'), str) and m['category'], f"category set ({m.get('category')})")
mc = m.get('minClientVersions', {})
check(all(re.fullmatch(r'\d+\.\d+\.\d+|never', str(v)) for v in mc.values()) and mc, f'minClientVersions well-formed ({mc})')
check(mc.get('cursor') and mc.get('cursor') != 'never', f"listed for Cursor ({mc.get('cursor')})")
check(mc.get('grokbot') and mc.get('grokbot') != 'never', f"listed for Grok Bot ({mc.get('grokbot')})")
check(mc.get('sand') == mc.get('grokbot'), 'deprecated sand client id matches grokbot')
cl = (root / 'CHANGELOG.md').read_text() if (root / 'CHANGELOG.md').exists() else ''
check(re.search(rf"^## {re.escape(m.get('version', '?'))}\b", cl, re.M) is not None, 'CHANGELOG has an entry for this version')

# ---------- 2. Paths ----------
section('2. Declared paths')
for k in ['skills', 'rules', 'commands', 'mcpServers', 'logo']:
    p = m.get(k)
    if p is None:
        check(False, f'{k} declared'); continue
    ok = not (p.startswith('/') or '..' in p or '://' in p)
    check(ok, f'{k} is relative ({p})')
    check(ok and (root / p).exists(), f'{k} exists')

# ---------- 3. Components ----------
section('3. Components and frontmatter')
def frontmatter(path):
    mt = re.match(r'---\n(.*?)\n---\n', path.read_text(), re.S)
    if not mt: return None
    return {k.strip(): v.strip() for k, v in (l.split(':', 1) for l in mt.group(1).splitlines() if ':' in l)}
skills = sorted((root / 'skills').glob('*/SKILL.md'))
check(bool(skills), f'skills/*/SKILL.md discovered ({len(skills)})')
for s in skills:
    fm = frontmatter(s)
    check(fm and fm.get('name') == s.parent.name and fm.get('description'), f'{rel(s)}: name matches folder, description set')
rules = sorted((root / 'rules').glob('*.mdc'))
check(bool(rules), f'rules/*.mdc discovered ({len(rules)})')
for r in rules:
    fm = frontmatter(r)
    check(fm and fm.get('description') and fm.get('alwaysApply') in ('true', 'false'), f'{rel(r)}: description and boolean alwaysApply')
cmds = sorted((root / 'commands').glob('*.md'))
check(bool(cmds), f'commands/*.md discovered ({len(cmds)})')
for c in cmds:
    fm = frontmatter(c)
    check(fm and fm.get('name') == c.stem and fm.get('description'), f'{rel(c)}: name matches file, description set')

# ---------- 4. MCP server ----------
section('4. MCP server (mcp.json)')
try:
    mj = json.loads((root / m.get('mcpServers', 'mcp.json')).read_text()); check(True, 'mcp.json parses')
except Exception as e:
    mj = {}; check(False, f'mcp.json parses ({e})')
servers = mj.get('mcpServers', mj)
check(len(servers) == 1, f'one focused server ({list(servers)})')
for name, s in servers.items():
    check(s.get('command') == 'node', f"{name}: stdio command is node ({s.get('command')})")
    for a in s.get('args', []):
        if '${CURSOR_PLUGIN_ROOT}' in a:
            f = root / a.replace('${CURSOR_PLUGIN_ROOT}/', '')
            check(f.is_file(), f'{name}: arg resolves to a file ({rel(f) if f.exists() else a})')
            if f.suffix == '.mjs':
                check(subprocess.run(['node', '--check', str(f)]).returncode == 0, f'{rel(f)} passes node --check')
        else:
            check(not a.startswith('/') and '..' not in a, f'{name}: arg is plugin-root relative ({a})')

# ---------- 5. Variables and secrets ----------
section('5. Variables and secrets')
v = m.get('variables', {})
declared = set(v.get('properties', {}))
check(v.get('type') == 'object', 'variables top-level type is object')
OK_KEYS = {'type', 'title', 'description', 'default', 'enum', 'format'}
check(all(set(p) <= OK_KEYS and p.get('type') in ('string', 'number', 'integer', 'boolean') for p in v.get('properties', {}).values()), 'each variable uses simple schema keys and a scalar type')
check(set(v.get('required', [])) <= declared, 'required lists declared variables')
check(not any(re.search(r'TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL', n, re.I) for n in declared), f'no token or secret variable ({sorted(declared)})')
used = set()
for f in root.rglob('*.json'):
    if '.git' in f.parts: continue
    used |= {x for x in re.findall(r'\$\{([^}:]+)\}', f.read_text()) if x not in ('CURSOR_PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT')}
check(used <= declared, f'every ${{VAR}} used is declared ({sorted(used - declared) or "ok"})')
check(declared <= used, f'every declared variable is used ({sorted(declared - used) or "ok"})')
SECRET = re.compile(r'eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY')
hits = []
bins = []
for f in root.rglob('*'):
    if not f.is_file() or '.git' in f.parts: continue
    b = f.read_bytes()
    if b[:4] in (b'\x7fELF', b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe'): bins.append(rel(f))
    if SECRET.search(b.decode('utf8', 'ignore')): hits.append(rel(f))
check(not hits, f'no secrets in files {hits or ""}')
check(not bins, f'no bundled binaries (orthanc is never bundled) {bins or ""}')

# ---------- 6. Logo ----------
section('6. Logo')
lp = root / m.get('logo', 'assets/logo.svg')
check(lp.is_file(), f'logo exists in repo ({rel(lp) if lp.exists() else m.get("logo")})')
if lp.is_file():
    check(lp.suffix == '.svg' and lp.stat().st_size < 20_000, f'SVG under 20 KB ({lp.stat().st_size} bytes)')
    try:
        el = ElementTree.fromstring(lp.read_text()); check(True, 'valid XML')
        vb = [float(x) for x in el.get('viewBox', '0 0 0 0').split()]
        check(len(vb) == 4 and vb[2] == vb[3] > 0, f'square viewBox ({el.get("viewBox")})')
        txt = lp.read_text()
        check('<script' not in txt and 'http://' not in txt.replace('http://www.w3.org/2000/svg', '') and 'href' not in txt, 'no scripts or external references')
    except Exception as e:
        check(False, f'valid XML ({e})')

# ---------- 7. README ----------
section('7. README')
rd = (root / 'README.md').read_text() if (root / 'README.md').exists() else ''
heads = {h.strip().lower() for h in re.findall(r'^#{2,3} (.+)$', rd, re.M)}
for h in ['what\'s inside', 'install', 'security model', 'network', 'troubleshooting', 'compatibility', 'examples', 'license']:
    check(h in heads, f'section "{h}"')
low = rd.lower()
check('does not include orthanc' in low and 'official' in low and 'binary' in low, 'states the official orthanc binary is required and not bundled')
check('not affiliated with' in low and 'palantir' in low, 'states it is not affiliated with Palantir')
check('operator_approved' in rd and 'never adds `--apply`' in rd, 'documents plan-first writes and the explicit confirm')
check(m.get('repository', '#') in rd, 'links the repository')
check(all(t in rd for t in ['orthanc_help', 'orthanc_cli', 'orthanc_status', '/orthanc-onboard']), 'covers every tool and the command')
check(all(rel(p) in rd or p.name in rd for p in skills + rules + cmds), 'covers every skill, rule and command file')
check('filter:requestblocked' in low and 'allowlist' in low, 'Network section explains IP allowlists')
check('no token variable' in low, 'states there is no token variable')

# ---------- 8. Scope ----------
section('8. Scope')
tools = re.findall(r"name: '(orthanc_\w+)'", (root / 'mcp/server.mjs').read_text())
check(sorted(set(tools)) == ['orthanc_cli', 'orthanc_help', 'orthanc_status'], f'exactly three tools ({sorted(set(tools))})')
check(not (root / 'hooks').exists() and not (root / 'agents').exists(), 'no hooks or agents shipped')
check((root / '.gitignore').exists(), '.gitignore present')
src = (root / 'mcp/server.mjs').read_text()
check('orthanc-credentials' not in src and 'keychain' not in src.lower(), 'server never names the credential store files')
check("cmd.kind === 'mutation'" in src and 'operator_approved' in src, 'a Foundry mutation with --apply requires operator_approved')

# ---------- 9. Directory packaging ----------
section('9. Directory packaging (LICENSE, logo PNG, MCP Registry)')
lic_text = (root / 'LICENSE').read_text()
check(lic_text.lstrip().startswith('MIT License') and 'This license covers' not in lic_text, 'LICENSE is the unmodified MIT text, so GitHub detects it')
png = root / 'assets/logo.png'
check(png.is_file() and png.read_bytes()[:8] == b'\x89PNG\r\n\x1a\n', 'assets/logo.png is a PNG (for forms that want a PNG logo)')
if png.is_file():
    import struct
    w, h = struct.unpack('>II', png.read_bytes()[16:24])
    check(w == 512 and h == 512, f'logo.png is the 512 px square listing asset ({w}x{h})')
pk = json.loads((root / 'package.json').read_text()) if (root / 'package.json').exists() else {}
sj = json.loads((root / 'server.json').read_text()) if (root / 'server.json').exists() else {}
check(pk.get('version') == m.get('version') == sj.get('version'), f"package.json, server.json and plugin.json versions match ({pk.get('version')}, {sj.get('version')}, {m.get('version')})")
check(pk.get('mcpName') == sj.get('name') and str(sj.get('name', '')).startswith('io.github.zaycruz/'), f"server.json name matches package.json mcpName ({sj.get('name')})")
check(len(sj.get('description', '')) <= 100, f"server.json description is at most 100 chars ({len(sj.get('description', ''))})")
pkgs = sj.get('packages') or [{}]
check(pkgs[0].get('identifier') == pk.get('name') and pkgs[0].get('version') == pk.get('version'), 'server.json package matches package.json name and version')
check(not any(e.get('isSecret') for e in pkgs[0].get('environmentVariables', [])), 'server.json declares no secret environment variable')

# ---------- report ----------
failed = 0
for name, items in sections.items():
    bad = [x for x in items if not x[0]]
    failed += len(bad)
    print(f"{'PASS' if not bad else 'FAIL'}  {name}  ({len(items) - len(bad)}/{len(items)})")
    for ok, msg in items:
        if not ok or '-v' in sys.argv: print(f"      {'ok  ' if ok else 'FAIL'} {msg}")
print('\nSchema notes: category is an unconstrained string; minClientVersions keys cursor, grokbot, and sand are in the plugin schema; logo pixel size is not (this repo pins assets/logo.png at 512). Publish-form fields are not in the schema.')
sys.exit(1 if failed else 0)
