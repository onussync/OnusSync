import assert from 'node:assert/strict';
import test from 'node:test';
import { accentVariables, parseAccentColor, parseAppearance, parseQuickReplies } from '../src/appearance.ts';
import { parseInline, parseMarkdown, safeHref } from '../src/ui/markdown.ts';

test('accent colour: only #rgb / #rrggbb are accepted and normalized', () => {
  assert.equal(parseAccentColor('#7C3AED'), '#7c3aed');
  assert.equal(parseAccentColor(' #0f0 '), '#00ff00');
  for (const value of ['red', '#12345', '#1234567', 'rgb(1,2,3)', '#7c3aed; background:url(x)', 'url(javascript:x)', '', undefined, 42]) {
    assert.equal(parseAccentColor(value), null, String(value));
  }
});

test('accent variables pick the more readable text colour and a lighter accent', () => {
  assert.deepEqual(accentVariables('#7c3aed'), { '--osw-accent': '#7c3aed', '--osw-accent-bright': '#9965f1', '--osw-accent-contrast': '#ffffff' });
  assert.equal(accentVariables('#0ea5e9')['--osw-accent-contrast'], '#04101f');
  assert.equal(accentVariables('#facc15')['--osw-accent-contrast'], '#04101f');
  assert.equal(accentVariables('#111827')['--osw-accent-contrast'], '#ffffff');
});

test('quick replies: pipe list or array, trimmed, deduplicated, at most 4 of up to 60 characters', () => {
  assert.deepEqual(parseQuickReplies(' Track my order | Return policy |Track my order||'), ['Track my order', 'Return policy']);
  assert.deepEqual(parseQuickReplies(['a', 'b', 'c', 'd', 'e']), ['a', 'b', 'c', 'd']);
  assert.deepEqual(parseQuickReplies(['x'.repeat(61), 'ok', 7, null]), ['ok']);
  assert.deepEqual(parseQuickReplies(undefined), []);
  assert.deepEqual(parseAppearance({ accentColor: 'nope', quickReplies: 'Hi' }), { accentColor: null, quickReplies: ['Hi'] });
});

test('safeHref keeps http(s), mailto and tel only', () => {
  assert.equal(safeHref('https://shop.example/help'), 'https://shop.example/help');
  assert.equal(safeHref('mailto:hi@shop.example'), 'mailto:hi@shop.example');
  assert.equal(safeHref('tel:+15551234'), 'tel:+15551234');
  for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.example', '/relative', 'https://']) {
    assert.equal(safeHref(href), null, href);
  }
});

test('inline markdown: bold, italic, code, safe links, bare URLs; unsafe or ambiguous syntax stays text', () => {
  assert.deepEqual(parseInline('Hi **there** and *you* `x*y` [docs](https://d.example) see https://s.example/a.'), [
    { type: 'text', text: 'Hi ' },
    { type: 'strong', children: [{ type: 'text', text: 'there' }] },
    { type: 'text', text: ' and ' },
    { type: 'em', children: [{ type: 'text', text: 'you' }] },
    { type: 'text', text: ' ' },
    { type: 'code', text: 'x*y' },
    { type: 'text', text: ' ' },
    { type: 'link', href: 'https://d.example', children: [{ type: 'text', text: 'docs' }] },
    { type: 'text', text: ' see ' },
    { type: 'link', href: 'https://s.example/a', children: [{ type: 'text', text: 'https://s.example/a' }] },
    { type: 'text', text: '.' },
  ]);
  assert.deepEqual(parseInline('[click](javascript:alert(1))'), [{ type: 'text', text: '[click](javascript:alert(1))' }]);
  assert.deepEqual(parseInline('2 * 3 * 4 and __init__ and window.__x'), [{ type: 'text', text: '2 * 3 * 4 and __init__ and window.__x' }]);
  assert.deepEqual(parseInline('<script>alert(1)</script>'), [{ type: 'text', text: '<script>alert(1)</script>' }]);
});

test('block markdown: paragraphs keep line breaks, lists group, headings become bold', () => {
  assert.deepEqual(parseMarkdown('## Rooms\nLine one\nline two\n\n- Wi-Fi\n- **Pool**\n\n3. Check in\n4. Relax'), [
    { type: 'heading', children: [{ type: 'text', text: 'Rooms' }] },
    { type: 'paragraph', children: [{ type: 'text', text: 'Line one\nline two' }] },
    { type: 'list', ordered: false, start: 1, items: [[{ type: 'text', text: 'Wi-Fi' }], [{ type: 'strong', children: [{ type: 'text', text: 'Pool' }] }]] },
    { type: 'list', ordered: true, start: 3, items: [[{ type: 'text', text: 'Check in' }], [{ type: 'text', text: 'Relax' }]] },
  ]);
  assert.deepEqual(parseMarkdown('**bold start** of a line'), [
    { type: 'paragraph', children: [{ type: 'strong', children: [{ type: 'text', text: 'bold start' }] }, { type: 'text', text: ' of a line' }] },
  ]);
  assert.deepEqual(parseMarkdown(''), []);
});
