// The briefing's pure parts: a decision doc's header, the SVG sanitizer the
// diagrams go through, and where a link in a notebook doc goes. Imports
// stay relative and free of server-only so `npm test` compiles this file on
// its own.

// BRIEFING is the chief of staff's briefing: the notebook doc factory/briefing.
export const BRIEFING = { scope: 'factory', name: 'briefing' };

// DECISIONS is the name prefix of a decision doc in a project's notebook.
export const DECISIONS = 'decisions/';

// APPROVE_REJECT are a decision's choices when its header lists none.
export const APPROVE_REJECT = ['approve', 'reject'];

// Decision is a decision doc's header and the markdown after it.
export type Decision = {
  status: string; // open, or decided once the person chose
  options: string[];
  recommend?: string;
  choice?: string; // set when decided
  body: string;
};

const HEADER = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;

// parseDecision reads a decision doc: a header between --- lines with
// status, options ([a, b] or a, b), recommend and, once decided, choice;
// then markdown. A doc without a header, or without a status, is no
// decision.
export function parseDecision(text: string): Decision | undefined {
  const m = HEADER.exec(text.replace(/\r\n?/g, '\n'));
  if (!m) return undefined;
  const fields: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*$/.exec(line);
    if (kv) fields[kv[1].toLowerCase()] = kv[2];
  }
  const status = unquote(fields.status ?? '').toLowerCase();
  if (!status) return undefined;
  const list = (fields.options ?? '').replace(/^\[(.*)\]$/, '$1');
  const options = [...new Set(list.split(',').map(unquote).filter(Boolean))];
  return {
    status,
    options,
    recommend: unquote(fields.recommend ?? '') || undefined,
    choice: unquote(fields.choice ?? '') || undefined,
    body: text.replace(/\r\n?/g, '\n').slice(m[0].length),
  };
}

const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, '$2').trim();

// choices are the buttons a decision gets: its options, or approve and
// reject when it lists none.
export function choices(d: Pick<Decision, 'options'>): string[] {
  return d.options.length ? d.options : APPROVE_REJECT;
}

// markDecided rewrites a decision doc's header to status: decided with the
// choice, and leaves the rest of the doc as it was.
export function markDecided(text: string, choice: string): string {
  text = text.replace(/\r\n?/g, '\n');
  const m = HEADER.exec(text);
  if (!m) return text;
  const clean = choice.replace(/[\n\r]/g, ' ').trim();
  const lines = m[1].split('\n').filter((l) => !/^\s*choice\s*:/i.test(l));
  const out = lines.map((l) => (/^\s*status\s*:/i.test(l) ? 'status: decided' : l));
  out.push(`choice: ${clean}`);
  return `---\n${out.join('\n')}\n---\n${text.slice(m[0].length)}`;
}

// taskHref is where a task link goes: [name](task:name) opens the task on
// the main page, /?task=<name>.
export function taskHref(name: string): string {
  return `/?task=${encodeURIComponent(name)}`;
}

// linkTarget says where a markdown link may go: task:<name> to the task on
// the main page, and http(s) and mailto out of the app. Anything else is
// no link.
export function linkTarget(href: string): { href: string; external: boolean } | undefined {
  const task = /^task:(.+)$/i.exec(href);
  if (task) return { href: taskHref(safeDecode(task[1]).trim()), external: false };
  if (/^(https?:|mailto:)/i.test(href)) return { href, external: true };
  return undefined;
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

// svgImage says whether an image link is a diagram the briefing draws: an
// .svg on internalapps, where the diagram app serves them, or on this
// app's own origin. Nowhere else, so a doc can't make the page call out.
export function svgImage(src: string): boolean {
  return /^(https:\/\/internalapps(-sandbox)?\.column\.com\/|\/(?![\/\\]))[^\s"'<>\\]*\.svg([?#][^\s"'<>]*)?$/i.test(src);
}

// The SVG elements a diagram keeps. Others lose their tag and keep what is
// inside it; DROP lose everything inside too.
const ELEMENTS = new Set(
  [
    'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'textpath', 'defs',
    'marker', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern', 'symbol', 'use', 'title', 'desc',
    'style', 'filter', 'fegaussianblur', 'feoffset', 'feblend', 'fecolormatrix', 'femerge', 'femergenode', 'feflood',
    'fecomposite', 'fedropshadow',
  ],
);
const DROP = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'handler', 'listener', 'noscript']);

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<!DOCTYPE[^[>]*(?:\[[\s\S]*?\])?\s*>|<![^>]*>|<\?[\s\S]*?(?:\?>|$)|<\/\s*([A-Za-z][\w:.-]*)\s*>|<([A-Za-z][\w:.-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g;
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

// sanitizeSvg keeps a drawing and nothing that runs: no scripts, no event
// handlers, no foreign objects, no links or references outside the doc,
// no doctype or entities. It rebuilds the markup from what it keeps, and
// returns '' when what's left isn't an <svg>. The page also only ever
// draws the result as an image, where nothing would run anyway.
export function sanitizeSvg(svg: string): string {
  const out: string[] = [];
  const open: { name: string; kept: boolean }[] = [];
  let dropping = 0; // depth inside a DROP element
  let inStyle = false;
  let last = 0;
  const text = (s: string) => {
    if (dropping || !s) return;
    out.push(inStyle ? cleanCss(s) : escapeText(s));
  };
  for (const m of svg.matchAll(TOKEN)) {
    text(svg.slice(last, m.index));
    last = m.index + m[0].length;
    const [, cdata, close, tag, attrs, selfClose] = m;
    if (cdata !== undefined) {
      text(cdata);
      continue;
    }
    if (close) {
      const name = close.toLowerCase();
      const i = open.map((o) => o.name).lastIndexOf(name);
      if (i < 0) continue;
      for (const o of open.splice(i).reverse()) {
        if (DROP.has(o.name)) dropping--;
        else if (o.kept && !dropping) out.push(`</${realName(o.name)}>`);
        if (o.name === 'style') inStyle = false;
      }
      continue;
    }
    if (!tag) continue; // a comment, doctype or processing instruction
    const name = tag.toLowerCase();
    if (DROP.has(name)) {
      if (!selfClose) {
        dropping++;
        open.push({ name, kept: false });
      }
      continue;
    }
    const kept = ELEMENTS.has(name) && !dropping;
    if (kept) out.push(`<${realName(name)}${cleanAttrs(name, attrs ?? '')}${selfClose ? '/' : ''}>`);
    if (!selfClose) {
      open.push({ name, kept });
      if (name === 'style') inStyle = true;
    }
  }
  text(svg.slice(last));
  for (const o of open.reverse()) if (o.kept && !DROP.has(o.name)) out.push(`</${realName(o.name)}>`);
  const result = out.join('').trim();
  return /^<svg[\s>/]/.test(result) ? result : '';
}

// SVG's mixed-case names, which the XML parser needs as they are.
const CASED: Record<string, string> = {
  textpath: 'textPath', lineargradient: 'linearGradient', radialgradient: 'radialGradient', clippath: 'clipPath',
  fegaussianblur: 'feGaussianBlur', feoffset: 'feOffset', feblend: 'feBlend', fecolormatrix: 'feColorMatrix',
  femerge: 'feMerge', femergenode: 'feMergeNode', feflood: 'feFlood', fecomposite: 'feComposite', fedropshadow: 'feDropShadow',
};
const realName = (lower: string) => CASED[lower] ?? lower;

function cleanAttrs(element: string, raw: string): string {
  const kept = new Map<string, string>();
  for (const a of raw.matchAll(ATTR)) {
    const name = a[1];
    const value = a[2] ?? a[3] ?? a[4] ?? '';
    const lower = name.toLowerCase();
    if (!/^[A-Za-z_][\w:.-]*$/.test(name) || lower.startsWith('on')) continue;
    const flat = decodeEntities(value).replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
    if (/(javascript|vbscript|data):/.test(flat) && !lower.startsWith('xmlns')) continue;
    if ((lower === 'href' || lower === 'xlink:href') && !value.startsWith('#')) continue;
    if (/url\((?!['"]?#)/.test(flat)) continue;
    if (lower === 'style') {
      kept.set(name, cleanCss(value));
      continue;
    }
    if (lower === 'xmlns' && value !== 'http://www.w3.org/2000/svg') continue;
    if (lower === 'xmlns:xlink' && value !== 'http://www.w3.org/1999/xlink') continue;
    if (lower.startsWith('xmlns:') && lower !== 'xmlns:xlink') continue;
    kept.set(name, value);
  }
  if (element === 'svg') kept.set('xmlns', 'http://www.w3.org/2000/svg');
  return [...kept].map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');
}

// cleanCss drops what a stylesheet could fetch or run: @import, and url()
// to anything but an id in the drawing.
function cleanCss(css: string): string {
  return escapeAll(
    decodeEntities(css)
      .replace(/\/\*[\s\S]*?(\*\/|$)/g, '')
      .replace(/\\[0-9a-f]{1,6}\s?/gi, (e) => String.fromCodePoint(parseInt(e.slice(1), 16) % 0x110000 || 0xfffd))
      .replace(/\\(.)/g, '$1')
      .replace(/@import[^;]*;?/gi, '')
      .replace(/url\(\s*(?!['"]?#)[^)]*\)/gi, 'none')
      .replace(/expression\s*\(/gi, '(')
      .replace(/javascript:/gi, ''),
  );
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) % 0x110000))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Number(d) % 0x110000))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;|&newline;/gi, '')
    .replace(/&(lt|gt|quot|apos);/g, (_, n: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'" })[n] ?? '')
    .replace(/&amp;/g, '&');
}

// escapeAll escapes text that is decoded already, entities and all.
const escapeAll = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// escapeText keeps entities a drawing already escaped and escapes any
// other & and every <.
const escapeText = (s: string) => s.replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

// svgDataUri is a sanitized drawing as an image source.
export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// splitNeedsYou splits the briefing doc after its Needs you section, where
// the open decisions go: head ends with that section, rest starts at the
// next heading as big or bigger. Without the heading it's undefined.
export function splitNeedsYou(text: string): { head: string; rest: string } | undefined {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let fenced = false;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fenced = !fenced;
    const h = !fenced && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
    if (!h) continue;
    if (!level && /^needs you\b/i.test(h[2])) level = h[1].length;
    else if (level && h[1].length <= level) return { head: lines.slice(0, i).join('\n'), rest: lines.slice(i).join('\n') };
  }
  return level ? { head: text, rest: '' } : undefined;
}
