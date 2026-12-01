/**
 * A deliberately small Markdown subset for assistant and team replies: paragraphs, line breaks,
 * bullet/numbered lists, `#` headings (shown bold), **bold**, *italic*, `code`, [links](url) and
 * bare https:// links. `__bold__` is intentionally unsupported: it would mangle identifiers such
 * as `__init__` or `window.__x`. The output is a plain data tree that the UI turns into React text nodes;
 * HTML in a message is never parsed, so `<script>` or `<img onerror>` stays literal text.
 * Links are kept only for http(s), mailto: and tel: targets; anything else (javascript:, data:)
 * is rendered as its plain text.
 */
export type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: Inline[] };

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; children: Inline[] }
  | { type: 'list'; ordered: boolean; start: number; items: Inline[][] };

const SAFE_LINK = /^(https?:\/\/|mailto:|tel:)/i;
const BULLET = /^\s*[-*•]\s+(.*)$/;
const ORDERED = /^\s*(\d{1,6})[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

export function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (!SAFE_LINK.test(href)) return null;
  try {
    // Validates the URL; mailto:/tel: parse as opaque URLs.
    new URL(href);
    return href;
  } catch {
    return null;
  }
}

// Order matters: code first (its content is literal), then links, then emphasis.
const INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*|\*(?!\s)([^*\n]+?)(?<!\s)\*|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/;

export function parseInline(text: string): Inline[] {
  const result: Inline[] = [];
  let rest = text;

  const pushText = (value: string) => {
    if (!value) return;
    const last = result.at(-1);
    if (last?.type === 'text') last.text += value;
    else result.push({ type: 'text', text: value });
  };

  while (rest) {
    const match = INLINE.exec(rest);
    if (!match) {
      pushText(rest);
      break;
    }

    pushText(rest.slice(0, match.index));
    const [whole, code, linkText, linkHref, strong, em, bareUrl] = match;

    if (code !== undefined) {
      result.push({ type: 'code', text: code });
    } else if (linkText !== undefined && linkHref !== undefined) {
      const href = safeHref(linkHref);
      if (href) result.push({ type: 'link', href, children: parseInline(linkText) });
      else pushText(whole);
    } else if (strong !== undefined) {
      result.push({ type: 'strong', children: parseInline(strong) });
    } else if (em !== undefined) {
      result.push({ type: 'em', children: parseInline(em) });
    } else if (bareUrl !== undefined) {
      const href = safeHref(bareUrl);
      if (href) result.push({ type: 'link', href, children: [{ type: 'text', text: bareUrl }] });
      else pushText(whole);
    }

    rest = rest.slice(match.index + whole.length);
  }

  return result;
}

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', children: parseInline(paragraph.join('\n')) });
    paragraph = [];
  };

  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    const bullet = BULLET.exec(line);
    const ordered = bullet ? null : ORDERED.exec(line);
    const heading = bullet || ordered ? null : HEADING.exec(line);

    if (bullet || ordered) {
      flushParagraph();
      const isOrdered = Boolean(ordered);
      const content = (bullet ? bullet[1] : ordered?.[2]) ?? '';
      const last = blocks.at(-1);
      if (last?.type === 'list' && last.ordered === isOrdered) last.items.push(parseInline(content));
      else blocks.push({ type: 'list', ordered: isOrdered, start: ordered ? Number(ordered[1]) : 1, items: [parseInline(content)] });
    } else if (heading) {
      flushParagraph();
      blocks.push({ type: 'heading', children: parseInline(heading[1] ?? '') });
    } else if (line.trim() === '') {
      flushParagraph();
    } else {
      paragraph.push(line);
    }
  }

  flushParagraph();
  return blocks;
}
