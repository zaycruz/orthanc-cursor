"""Validate the plugin against the create-plugin-scaffold guardrails and Cursor's variables rule."""
import json, re, sys
from pathlib import Path
root = Path(__file__).resolve().parent.parent
errs = []
m = json.loads((root / '.cursor-plugin/plugin.json').read_text())
if not re.fullmatch(r'[a-z0-9]([a-z0-9.-]*[a-z0-9])?', m['name']): errs.append('name not kebab-case')
for k in ['version', 'description', 'author', 'license', 'keywords']:
    if k not in m: errs.append(f'missing recommended {k}')
for k in ['skills', 'rules', 'commands', 'mcpServers', 'logo']:
    p = m.get(k)
    if p is None: continue
    if p.startswith('/') or '..' in p or '://' in p: errs.append(f'{k} path not relative: {p}')
    elif not (root / p).exists(): errs.append(f'{k} path missing: {p}')
declared = set(m.get('variables', {}).get('properties', {}))
v = m.get('variables', {})
if v and v.get('type') != 'object': errs.append('variables top-level type must be object')
used = set()
for f in root.rglob('*.json'):
    if '.git' in f.parts: continue
    for var in re.findall(r'\$\{([^}:]+)\}', f.read_text()):
        if var not in ('CURSOR_PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT', 'userHome', 'workspaceFolder'): used.add(var)
if used - declared: errs.append(f'undeclared variables: {used - declared}')
if any('TOKEN' in d or 'SECRET' in d for d in declared): errs.append('token variable declared')
def fm(path, keys):
    t = path.read_text()
    mt = re.match(r'---\n(.*?)\n---\n', t, re.S)
    if not mt: errs.append(f'{path.relative_to(root)}: no frontmatter'); return
    for k in keys:
        if not re.search(rf'^{k}:', mt.group(1), re.M): errs.append(f'{path.relative_to(root)}: missing {k}')
for p in (root / 'skills').glob('*/SKILL.md'): fm(p, ['name', 'description'])
for p in (root / 'rules').glob('*.mdc'): fm(p, ['description', 'alwaysApply'])
for p in (root / 'commands').glob('*.md'): fm(p, ['name', 'description'])
for f in ['README.md', 'LICENSE', 'CHANGELOG.md']:
    if not (root / f).exists(): errs.append(f'missing {f}')
if any(p.name == 'orthanc' and p.is_file() for p in root.rglob('*') if '.git' not in p.parts): errs.append('orthanc binary inside plugin')
print(f'variables declared={sorted(declared)} used={sorted(used)}')
print('\n'.join(errs) if errs else 'VALID')
sys.exit(1 if errs else 0)
