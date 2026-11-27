"""Build the existing admin page without changing its DOM or global API.

Run: python tools/build_admin.py
Editable input: ui-src/admin/index.html (created once from the pre-split page).
Generated output: ui-deploy/admin/index.html and content-addressed assets.
Templates remain templates; their external resources are fetched only on use.
"""
from __future__ import annotations
import argparse
import base64
import gzip
import hashlib
import html
from html.parser import HTMLParser
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BACKUP = ROOT / '_backup_static_20261126'
SOURCE = ROOT / 'ui-src/admin/index.html'
TARGET = ROOT / 'ui-deploy/admin/index.html'
ASSETS = ROOT / 'ui-deploy/assets/admin'
REPORT = ROOT / 'tools/reports/admin-build.json'
HEADERS = ROOT / 'ui-deploy/_headers'
ASSET_HEADERS = ('/assets/admin/*\n'
                 '  Cache-Control: public, max-age=31536000, immutable\n'
                 '  Access-Control-Allow-Origin: *\n'
                 '  X-Content-Type-Options: nosniff\n')

class Blocks(HTMLParser):
    """Use HTML raw-text parsing, not regex across embedded script/template text."""
    def __init__(self, text):
        super().__init__(convert_charrefs=False)
        self.text = text
        self.starts = [0]
        for i, char in enumerate(text):
            if char == '\n':
                self.starts.append(i + 1)
        self.template_depth = 0
        self.blocks = []
        self.active = None

    def absolute_position(self):
        line, column = self.getpos()
        return self.starts[line - 1] + column

    def handle_starttag(self, tag, attrs):
        if tag == 'template':
            self.template_depth += 1
        if tag in ('style', 'script'):
            if self.active:
                raise ValueError('Unexpected nested raw-text block')
            start = self.absolute_position()
            self.active = dict(tag=tag, attrs=dict(attrs), start=start,
                               content_start=start + len(self.get_starttag_text()),
                               template=bool(self.template_depth), line=self.getpos()[0])

    def handle_endtag(self, tag):
        if self.active and tag == self.active['tag']:
            block = self.active
            block['content_end'] = self.absolute_position()
            block['end'] = self.text.index('>', self.absolute_position()) + 1
            block['content'] = self.text[block['content_start']:block['content_end']]
            self.blocks.append(block)
            self.active = None
        if tag == 'template':
            self.template_depth -= 1


def merge_asset_headers(existing):
    """Change only the three managed keys in the exact asset-path rule."""
    lines = existing.splitlines(keepends=True)
    starts = [i for i, line in enumerate(lines) if line.strip() == '/assets/admin/*']
    if len(starts) > 1:
        raise ValueError('Multiple /assets/admin/* rules; consolidate before building')
    newline = '\r\n' if '\r\n' in existing else '\n'
    desired = {
        'cache-control': ('Cache-Control', 'public, max-age=31536000, immutable'),
        'access-control-allow-origin': ('Access-Control-Allow-Origin', '*'),
        'x-content-type-options': ('X-Content-Type-Options', 'nosniff'),
    }
    if not starts:
        separator = '' if not existing or existing.endswith(('\r', '\n')) else newline
        return existing + separator + ASSET_HEADERS.replace('\n', newline)
    start = starts[0]
    end = start + 1
    while end < len(lines):
        line = lines[end]
        if line.strip() and not line[0].isspace() and not line.lstrip().startswith('#'):
            break
        end += 1
    seen = set()
    merged = []
    for line in lines[start + 1:end]:
        stripped = line.strip()
        key = stripped.partition(':')[0].lstrip('!').strip().lower()
        if stripped.startswith('#') or key not in desired:
            merged.append(line)
        elif key not in seen:
            label, value = desired[key]
            merged.append(f'  {label}: {value}{newline}')
            seen.add(key)
    if merged and not merged[-1].endswith(('\r', '\n')):
        merged[-1] += newline
    missing = [f'  {label}: {value}{newline}' for key, (label, value) in desired.items() if key not in seen]
    rule = lines[start]
    if not rule.endswith(('\r', '\n')):
        rule += newline
    return ''.join(lines[:start] + [rule] + merged + missing + lines[end:])


def backup_headers_once(path, backup):
    """Record original presence too, so later builds never back up generated data."""
    state = backup / 'headers-before-merge.json'
    destination = backup / 'ui-deploy/_headers'
    if state.exists():
        metadata = json.loads(state.read_text(encoding='utf-8'))
        if metadata['existed']:
            if not destination.is_file() or hashlib.sha256(destination.read_bytes()).hexdigest() != metadata['sha256']:
                raise ValueError('Original headers backup is missing or changed')
        return
    if destination.exists():
        original = destination.read_bytes()
    elif path.exists():
        original = path.read_bytes()
        write_atomic(destination, original)
    else:
        original = None
    metadata = dict(existed=original is not None,
                    sha256=hashlib.sha256(original).hexdigest() if original is not None else None)
    write_atomic(state, (json.dumps(metadata, indent=2) + '\n').encode('utf-8'))


def backup_once():
    backup_headers_once(HEADERS, BACKUP)
    for rel in ('ui-deploy/admin/index.html', '_worker.v2.js', '_worker.js',
                'research/pages/admin_glass.html'):
        src = ROOT / rel
        dest = BACKUP / rel
        if src.exists() and not dest.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)


def write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_bytes(data)
    temporary.replace(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--asset-origin', default='https://edt-glass-ui.pages.dev')
    args = parser.parse_args()
    if not SOURCE.is_file():
        raise FileNotFoundError('Editable source is missing: ui-src/admin/index.html; restore its source backup before building')
    backup_once()
    existing_headers = HEADERS.read_bytes().decode('utf-8') if HEADERS.exists() else ''
    merged_headers = merge_asset_headers(existing_headers).encode('utf-8')
    text = SOURCE.read_text(encoding='utf-8')
    blocks = Blocks(text)
    blocks.feed(text)
    assert len(blocks.blocks) == 6, 'Upstream structure changed; inspect before rebuilding'
    assert sum(b['template'] for b in blocks.blocks) == 2
    bootstrap = blocks.blocks[0]
    assert bootstrap['tag'] == 'script' and 'document.currentScript' in bootstrap['content']
    edits = []
    manifest = []
    preload = None
    counters = {'css': 0, 'js': 0}
    ASSETS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='edt-admin-build-') as temp:
        for block in blocks.blocks[1:]:
            loader = 'css' if block['tag'] == 'style' else 'js'
            counters[loader] += 1
            role = 'optimizer' if block['template'] else ('app' if loader == 'js' else 'theme' if block['attrs'].get('id') else 'base')
            original = Path(temp) / f'{role}.{loader}'
            output = Path(temp) / f'{role}.min.{loader}'
            original.write_text(block['content'], encoding='utf-8')
            # Inherit stdio; errors/warnings surface directly rather than hidden pipes.
            subprocess.run(['node', str(ROOT / 'tools/frontend/minify.cjs'), str(original), str(output), loader], check=True)
            data = output.read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            name = f'{role}.{digest[:16]}.{loader}'
            url = args.asset_origin.rstrip('/') + '/assets/admin/' + name
            integrity = 'sha384-' + base64.b64encode(hashlib.sha384(data).digest()).decode()
            write_atomic(ASSETS / name, data)
            retained = ''
            for key in ('id', 'media', 'title', 'nonce'):
                if key in block['attrs']:
                    retained += f' {key}="{html.escape(block["attrs"][key] or "", quote=True)}"'
            common = f' crossorigin="anonymous" integrity="{integrity}"'
            if block['template']:
                common += (' data-edt-optimizer-asset'
                           ' onload="this.dataset.edtLoaded=\'true\'"'
                           ' onerror="this.dataset.edtLoadFailed=\'true\'"')
            if loader == 'css':
                replacement = f'<link rel="stylesheet" href="{url}"{retained}{common}>'
            else:
                # Classic script, deliberately not type=module: inline onclick and
                # parent/iframe bridges require the original global function names.
                replacement = f'<script data-cfasync="false" defer src="{url}"{retained}{common}></script>'
                if not block['template']:
                    preload = f'<link rel="preload" as="script" href="{url}"{common}>'
            edits.append((block['start'], block['end'], replacement))
            manifest.append(dict(role=role, kind=loader, file='assets/admin/' + name,
                                 url=url, integrity=integrity, sha256=digest,
                                 lazy=block['template'], sourceLine=block['line'],
                                 originalBytes=len(block['content'].encode()), bytes=len(data),
                                 gzipBytes=len(gzip.compress(data, mtime=0))))
    assert counters == {'css': 3, 'js': 2}
    for start, end, replacement in sorted(edits, reverse=True):
        text = text[:start] + replacement + text[end:]
    # Put preload after the unchanged bootstrap. This preserves its CSS anchor
    # and lets the browser fetch the main classic script while parsing the DOM.
    assert preload
    position = bootstrap['end']
    text = text[:position] + '\n\t' + preload + text[position:]
    encoded = text.encode('utf-8')
    write_atomic(TARGET, encoded)
    write_atomic(HEADERS, merged_headers)
    source_bytes = SOURCE.read_bytes()
    baseline_bytes = (BACKUP / 'ui-deploy/admin/index.html').read_bytes()
    initial = [a for a in manifest if not a['lazy']]
    report = dict(sourceSha256=hashlib.sha256(source_bytes).hexdigest(),
                  htmlSha256=hashlib.sha256(encoded).hexdigest(),
                  beforeSha256=hashlib.sha256(baseline_bytes).hexdigest(), sourceBytes=len(source_bytes),
                  beforeBytes=len(baseline_bytes), beforeGzipBytes=len(gzip.compress(baseline_bytes, mtime=0)),
                  htmlBytes=len(encoded), htmlGzipBytes=len(gzip.compress(encoded, mtime=0)),
                  initialBytes=len(encoded) + sum(a['bytes'] for a in initial),
                  initialGzipBytes=len(gzip.compress(encoded, mtime=0)) + sum(a['gzipBytes'] for a in initial),
                  assets=manifest)
    write_atomic(REPORT, (json.dumps(report, ensure_ascii=False, indent=2) + '\n').encode())
    print(json.dumps({k:v for k,v in report.items() if k != 'assets'}, indent=2))

if __name__ == '__main__':
    main()
