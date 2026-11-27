"""Validate the current build and preserve the original page's behavior hooks."""
import base64
from collections import Counter, defaultdict
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import unittest
import tempfile
from unittest.mock import patch
import build_admin
from build_admin import Blocks, ASSET_HEADERS, merge_asset_headers, backup_headers_once

ROOT = Path(__file__).resolve().parents[1]

class Structure(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.nodes = []
        self.raw = None
        self.asset_links = []
        self.depth = 0
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ('script', 'style'):
            self.raw = tag
            return
        if tag == 'link' and '/assets/admin/' in attrs.get('href', ''):
            self.asset_links.append((self.depth, attrs))
            return
        if tag == 'template':
            self.depth += 1
        self.nodes.append(('start', tag, attrs))
    def handle_endtag(self, tag):
        if self.raw == tag:
            self.raw = None
            return
        if tag == 'template':
            self.depth -= 1
        self.nodes.append(('end', tag))
    def handle_data(self, data):
        if not self.raw and data.strip():
            self.nodes.append(('text', data.strip()))
    def handle_entityref(self, name):
        if not self.raw:
            self.nodes.append(('entity', name))
    def handle_charref(self, name):
        if not self.raw:
            self.nodes.append(('charref', name))

class Behavior(HTMLParser):
    """Collect hooks per document/template without freezing layout or classes."""
    VOID_TAGS = frozenset(('area', 'base', 'br', 'col', 'embed', 'hr', 'img',
                           'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'))
    CONTROL_TAGS = frozenset(('input', 'select', 'textarea', 'button'))

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.elements = []
        self.stack = []
        self.by_id = defaultdict(list)
        self.inline_events = Counter()
        self.anonymous_templates = Counter()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        parent = self.stack[-1] if self.stack else None
        scope = parent['child_scope'] if parent else ()
        node = dict(tag=tag, attrs=attrs, parent=parent, scope=scope,
                    child_scope=scope, children=[], text=[])
        self.elements.append(node)
        if parent:
            parent['children'].append(node)
        if 'id' in attrs:
            self.by_id[(scope, attrs['id'])].append(node)
        for name, value in attrs.items():
            if name.startswith('on'):
                self.inline_events[(scope, tag, name, value)] += 1
        if tag == 'template':
            name = attrs.get('id')
            if not name:
                self.anonymous_templates[scope] += 1
                name = '@template-' + str(self.anonymous_templates[scope])
            node['child_scope'] = scope + (name,)
        if tag not in self.VOID_TAGS:
            self.stack.append(node)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index]['tag'] == tag:
                del self.stack[index:]
                break

    def handle_data(self, data):
        # An option without a value attribute derives its value from its text.
        for node in reversed(self.stack):
            if node['tag'] in ('script', 'style'):
                break
            if node['tag'] == 'option':
                node['text'].append(data)
                break

    @staticmethod
    def has_class(node, name):
        return name in (node['attrs'].get('class') or '').split()

    @staticmethod
    def descendants(node):
        for child in node['children']:
            if child['scope'] == node['scope']:
                yield child
                yield from Behavior.descendants(child)

    @staticmethod
    def control_signature(node):
        tag, attrs = node['tag'], node['attrs']
        default_type = {'input': 'text', 'button': 'submit'}.get(tag, '')
        control_type = (attrs.get('type') or default_type).lower()
        options = ()
        if tag == 'select':
            options = tuple(option['attrs'].get('value', ' '.join(''.join(option['text']).split()))
                            for option in Behavior.descendants(node) if option['tag'] == 'option')
        return tag, control_type, 'readonly' in attrs, options

    @property
    def controls(self):
        return Counter((node['scope'], self.control_signature(node))
                       for node in self.elements if node['tag'] in self.CONTROL_TAGS)


class BuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = (ROOT / 'ui-src/admin/index.html').read_text(encoding='utf-8')
        cls.built = (ROOT / 'ui-deploy/admin/index.html').read_text(encoding='utf-8')
        cls.report = json.loads((ROOT / 'tools/reports/admin-build.json').read_text(encoding='utf-8'))
        cls.a = Blocks(cls.source); cls.a.feed(cls.source)
        cls.b = Blocks(cls.built); cls.b.feed(cls.built)
    def test_page_content_and_structure_preserved(self):
        a = Structure(); a.feed(self.source)
        b = Structure(); b.feed(self.built)
        self.assertEqual(a.nodes, b.nodes)
    def test_bootstrap_preserved_byte_for_byte(self):
        self.assertEqual(self.a.blocks[0]['content'], self.b.blocks[0]['content'])
        self.assertIn('document.currentScript', self.b.blocks[0]['content'])
    def test_asset_hashes_integrity_and_bytes(self):
        self.assertEqual(len(self.report['assets']), 5)
        for asset in self.report['assets']:
            data = (ROOT / 'ui-deploy' / asset['file']).read_bytes()
            self.assertEqual(hashlib.sha256(data).hexdigest(), asset['sha256'])
            self.assertEqual('sha384-' + base64.b64encode(hashlib.sha384(data).digest()).decode(), asset['integrity'])
            self.assertEqual(len(data), asset['bytes'])
            self.assertIn(asset['sha256'][:16], asset['file'])
    def test_lazy_resources_remain_inside_template(self):
        lazy = [a for a in self.report['assets'] if a['lazy']]
        self.assertEqual(sorted(a['kind'] for a in lazy), ['css', 'js'])
        self.assertEqual([b['template'] for b in self.b.blocks], [False, True, False])
        self.assertEqual([b['attrs'].get('src') for b in self.b.blocks[1:]],
                         [a['url'] for a in self.report['assets'] if a['kind'] == 'js'])
        a = Structure(); a.feed(self.built)
        for depth, attrs in a.asset_links:
            if 'optimizer.' in attrs.get('href', ''):
                self.assertEqual(depth, 1)
    def test_classic_script_globals_and_sri(self):
        for block in self.b.blocks[1:]:
            attrs = block['attrs']
            self.assertNotEqual(attrs.get('type'), 'module')
            self.assertIn('defer', attrs)
            self.assertEqual(attrs.get('crossorigin'), 'anonymous')
            self.assertTrue(attrs.get('integrity', '').startswith('sha384-'))
    def test_original_backup_and_non_script_content_are_preserved(self):
        source = (ROOT / 'ui-src/admin/index.html').read_bytes()
        baseline = (ROOT / '_backup_static_20261126/ui-deploy/admin/index.html').read_bytes()
        self.assertEqual(hashlib.sha256(baseline).hexdigest(), '5135f47816dfa18f053c537c57b52eda60a127f2c380a464d73a4f6923b32195')
        self.assertEqual(hashlib.sha256(source).hexdigest(), self.report['sourceSha256'])
        original = Behavior(); original.feed(baseline.decode('utf-8-sig'))
        authored = Behavior(); authored.feed(source.decode('utf-8-sig'))
        # A redesign may move whole modules and add layout IDs/classes. Existing
        # hooks must remain in the same document/template, with their multiplicity.
        for key, nodes in original.by_id.items():
            with self.subTest(scope=key[0], element_id=key[1]):
                current = authored.by_id.get(key, [])
                self.assertEqual(len(current), len(nodes), 'Existing ID missing or duplicated')
                for before, after in zip(nodes, current):
                    if before['tag'] in Behavior.CONTROL_TAGS:
                        self.assertEqual(Behavior.control_signature(before),
                                         Behavior.control_signature(after))
                    for name, value in before['attrs'].items():
                        if name.startswith('on'):
                            self.assertIn(name, after['attrs'])
                            self.assertEqual(after['attrs'][name], value, 'ID-bound handler changed')
        # Include anonymous buttons/titles: moving or adding IDs must not hide a
        # lost event. New distinct hooks are allowed; existing counts stay exact.
        for event, count in original.inline_events.items():
            with self.subTest(inline_event=event):
                self.assertEqual(authored.inline_events[event], count)
        # Anonymous controls also retain tag/type/readonly and ordered option
        # values. Additional controls are allowed by the multiset subtraction.
        missing_controls = original.controls - authored.controls
        self.assertFalse(missing_controls, 'Existing form contracts changed: ' + repr(missing_controls))
        titles = [node for node in authored.elements if Behavior.has_class(node, 'module-title')]
        self.assertGreaterEqual(len(titles), sum(Behavior.has_class(node, 'module-title')
                                                for node in original.elements))
        for title in titles:
            with self.subTest(module_title=title['attrs'].get('id', title['attrs'].get('onclick'))):
                self.assertIsNotNone(title['parent'])
                self.assertTrue(Behavior.has_class(title['parent'], 'module'),
                                'Module titles must be direct children of .module')
        for previous in original.elements:
            if not Behavior.has_class(previous, 'line-editor'):
                continue
            key = (previous['scope'], previous['attrs'].get('id'))
            with self.subTest(editor=key):
                self.assertIsNotNone(key[1], 'Preserved editors need stable IDs')
                current = authored.by_id.get(key, [])
                self.assertEqual(len(current), 1)
                editor = current[0]
                for hook in ('line-editor', 'line-editor-wrap'):
                    if Behavior.has_class(previous, hook):
                        self.assertTrue(Behavior.has_class(editor, hook), 'Editor hook removed: ' + hook)
                descendants = list(Behavior.descendants(editor))
                gutter = next((node for node in descendants if Behavior.has_class(node, 'gutter')), None)
                area = next((node for node in descendants if Behavior.has_class(node, 'editor-area')), None)
                self.assertIsNotNone(gutter, 'Missing .gutter')
                self.assertIsNotNone(area, 'Missing .editor-area')
                self.assertTrue(any(node['tag'] == 'pre' for node in Behavior.descendants(gutter)),
                                'Missing .gutter pre')
                area_nodes = list(Behavior.descendants(area))
                self.assertTrue(any(Behavior.has_class(node, 'line-shades') for node in area_nodes),
                                'Missing .editor-area .line-shades')
                textarea_ids = {node['attrs'].get('id') for node in Behavior.descendants(previous)
                                if node['tag'] == 'textarea'}
                self.assertTrue(textarea_ids)
                self.assertLessEqual(textarea_ids, {node['attrs'].get('id') for node in area_nodes
                                                   if node['tag'] == 'textarea'},
                                     'Editor textarea moved outside .editor-area')
                if any(Behavior.has_class(node, 'line-highlight') for node in Behavior.descendants(previous)):
                    self.assertTrue(any(Behavior.has_class(node, 'line-highlight') for node in area_nodes),
                                    'Missing .editor-area .line-highlight')
        self.assertEqual(self.report['beforeSha256'], hashlib.sha256(baseline).hexdigest())
    def test_immutable_cache_and_cors_headers(self):
        headers = (ROOT / 'ui-deploy/_headers').read_bytes().decode('utf-8')
        self.assertEqual(merge_asset_headers(headers), headers)
        self.assertIn('Access-Control-Allow-Origin: *', headers)
        self.assertIn('max-age=31536000, immutable', headers)
    def test_header_merge_preserves_other_rules_and_custom_asset_headers(self):
        existing = ('# original\r\n/*\r\n  Content-Security-Policy: default-src self\r\n'
                    '  X-Frame-Options: DENY\r\n\r\n/assets/admin/*\r\n'
                    '  cache-control: max-age=0\r\n  ! Access-Control-Allow-Origin\r\n'
                    '  X-Custom: keep\r\n/private/*\r\n  X-Robots-Tag: noindex\r\n')
        merged = merge_asset_headers(existing)
        self.assertTrue(merged.startswith(existing.split('/assets/admin/*')[0]))
        self.assertTrue(merged.endswith('/private/*\r\n  X-Robots-Tag: noindex\r\n'))
        self.assertIn('  X-Custom: keep\r\n', merged)
        self.assertIn('  Cache-Control: public, max-age=31536000, immutable\r\n', merged)
        self.assertIn('  Access-Control-Allow-Origin: *\r\n', merged)
        self.assertEqual(merged, merge_asset_headers(merged))
    def test_header_rule_is_appended_without_replacing_existing_text(self):
        existing = '/login/*\n  X-Custom: keep'
        self.assertTrue(merge_asset_headers(existing).startswith(existing + '\n'))
        self.assertEqual(merge_asset_headers(''), ASSET_HEADERS)
    def test_duplicate_asset_rules_fail_without_silently_rewriting_them(self):
        with self.assertRaisesRegex(ValueError, 'Multiple'):
            merge_asset_headers('/assets/admin/*\n  X-A: one\n/assets/admin/*\n  X-B: two\n')
    def test_header_backup_preserves_original_bytes_across_rebuilds(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); current = root / '_headers'; backup = root / 'backup'
            original = b'/private/*\r\n  X-Custom: keep\r\n'
            current.write_bytes(original); backup_headers_once(current, backup)
            current.write_text(merge_asset_headers(original.decode()), encoding='utf-8')
            backup_headers_once(current, backup)
            self.assertEqual((backup / 'ui-deploy/_headers').read_bytes(), original)
            self.assertTrue(json.loads((backup / 'headers-before-merge.json').read_text())['existed'])
    def test_header_backup_records_original_absence(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); current = root / '_headers'; backup = root / 'backup'
            backup_headers_once(current, backup)
            current.write_text(ASSET_HEADERS, encoding='utf-8'); backup_headers_once(current, backup)
            self.assertFalse(json.loads((backup / 'headers-before-merge.json').read_text())['existed'])
            self.assertFalse((backup / 'ui-deploy/_headers').exists())
    def test_missing_authored_source_fails_before_writing_or_backing_up(self):
        with tempfile.TemporaryDirectory() as temp:
            missing = Path(temp) / 'missing.html'
            with patch.object(build_admin, 'SOURCE', missing), patch.object(build_admin, 'backup_once') as backup, patch('sys.argv', ['build_admin.py']):
                with self.assertRaisesRegex(FileNotFoundError, 'Editable source is missing'):
                    build_admin.main()
                backup.assert_not_called()
                self.assertFalse(missing.exists())
    def test_lazy_assets_expose_load_success_and_failure(self):
        block = self.b.blocks[1]
        self.assertIn('data-edt-optimizer-asset', block['attrs'])
        self.assertIn('edtLoaded', block['attrs']['onload'])
        self.assertIn('edtLoadFailed', block['attrs']['onerror'])
    def test_total_initial_transfer_is_reduced(self):
        self.assertLess(self.report['initialGzipBytes'], self.report['beforeGzipBytes'] * .75)
        self.assertLess(self.report['htmlBytes'], self.report['beforeBytes'] * .2)

if __name__ == '__main__':
    unittest.main(verbosity=2)
