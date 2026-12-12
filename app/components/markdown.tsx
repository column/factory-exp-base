import { Fragment } from 'react';
import Link from 'next/link';
import { Square, SquareCheck } from 'lucide-react';

import { MermaidDiagram, SvgDiagram } from '@/components/diagram';
import { linkTarget, svgImage } from '@/lib/briefing';

// Markdown draws the markdown agents write in the notebook: headings,
// paragraphs, lists (with tasks and nesting by indent), quotes, fenced code,
// tables, rules, and inline code, bold, italic and links. It builds React
// elements, never HTML, so a document can't inject anything; links go only
// to http(s) and mailto, and [name](task:name) opens the task on the main
// page. Diagrams draw inline as images: a ```mermaid or ```svg block, and
// ![alt](url.svg). Anything it doesn't know reads as text.
export function Markdown({ text }: { text: string }) {
  return <div className="space-y-3 text-paragraph break-words">{blocks(text.replace(/\r\n?/g, '\n').split('\n'))}</div>;
}

// InlineMarkdown draws one line of markdown inline: code, bold, italic and links.
export const InlineMarkdown = ({ text }: { text: string }) => <>{inline(text)}</>;

const heading = ['text-headline', 'text-small-headline', 'text-tiny-headline', 'text-paragraph font-medium', 'text-paragraph font-medium', 'text-paragraph-sm font-medium'];

function blocks(lines: string[]): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let i = 0;
  const k = () => out.length;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*(```|~~~)(.*)$/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      i++;
      const lang = fence[2].trim().toLowerCase();
      if (lang === 'mermaid' || lang === 'svg') {
        out.push(
          <div key={k()} className="overflow-x-auto">
            {lang === 'mermaid' ? <MermaidDiagram code={body.join('\n')} /> : <SvgDiagram svg={body.join('\n')} />}
          </div>,
        );
        continue;
      }
      out.push(
        <pre key={k()} className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-[12px] leading-relaxed">
          {body.join('\n')}
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const Tag = `h${h[1].length}` as 'h1';
      out.push(
        <Tag key={k()} className={`${heading[h[1].length - 1]} pt-1`}>
          {inline(h[2])}
        </Tag>,
      );
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push(<hr key={k()} className="border-border" />);
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push(
        <blockquote key={k()} className="space-y-3 border-l-2 pl-3 text-muted-foreground">
          {blocks(body)}
        </blockquote>,
      );
      continue;
    }
    if (isItem(line)) {
      const items: { indent: number; ordered: boolean; text: string }[] = [];
      for (; i < lines.length; i++) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m) items.push({ indent: m[1].replace(/\t/g, '  ').length, ordered: /\d/.test(m[2]), text: m[3] });
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) items[items.length - 1].text += ' ' + lines[i].trim();
        else break;
      }
      out.push(<List key={k()} items={items} />);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      out.push(
        <div key={k()} className="overflow-x-auto">
          <table className="w-full text-paragraph-sm">
            <thead>
              <tr className="border-b">
                {head.map((c, n) => (
                  <th key={n} className="px-2 py-1 text-left font-medium">
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, n) => (
                <tr key={n} className="border-b last:border-0">
                  {r.map((c, m) => (
                    <td key={m} className="px-2 py-1 align-top">
                      {inline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !startsBlock(lines[i]); i++) para.push(lines[i].trim());
    if (!para.length) para.push(lines[i++].trim());
    out.push(
      <p key={k()} className="leading-relaxed">
        {para.map((l, n) => (
          <Fragment key={n}>
            {n ? ' ' : null}
            {inline(l)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return out;
}

const isItem = (l: string) => /^\s*([-*+]|\d+[.)])\s+/.test(l);
const startsBlock = (l: string) => isItem(l) || /^\s*(#{1,6}\s|>|```|~~~)/.test(l);
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

function List({ items }: { items: { indent: number; ordered: boolean; text: string }[] }) {
  const base = Math.min(...items.map((x) => x.indent));
  return (
    <ul className="space-y-1">
      {items.map((it, n) => {
        const task = /^\[([ xX])\]\s+(.*)$/.exec(it.text);
        const number = it.ordered ? items.slice(0, n + 1).filter((x) => x.indent === it.indent && x.ordered).length : 0;
        return (
          <li key={n} className="flex gap-2 leading-relaxed" style={{ marginLeft: `${Math.min(6, Math.floor((it.indent - base) / 2)) * 1.25}rem` }}>
            <span className="flex w-4 shrink-0 justify-end text-muted-foreground tabular-nums" aria-hidden>
              {task ? (
                task[1] === ' ' ? <Square className="mt-[3px] size-3.5" /> : <SquareCheck className="mt-[3px] size-3.5" />
              ) : it.ordered ? (
                `${number}.`
              ) : (
                '•'
              )}
            </span>
            <span className={task && task[1] !== ' ' ? 'min-w-0 text-muted-foreground line-through' : 'min-w-0'}>{inline(task ? task[2] : it.text)}</span>
          </li>
        );
      })}
    </ul>
  );
}

// inline draws code, images, links, bold and italic within a line.
function inline(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /`([^`]+)`|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![\w])_([^_\s][^_]*)_(?![\w])/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = out.length;
    if (m[1] !== undefined) {
      out.push(
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
          {m[1]}
        </code>,
      );
    } else if (m[3] !== undefined) {
      out.push(
        svgImage(m[3]) ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={key} src={m[3]} alt={m[2]} className="inline-block max-w-full rounded-md border bg-background p-2" />
        ) : (
          <Fragment key={key}>{m[0]}</Fragment>
        ),
      );
    } else if (m[4] !== undefined) {
      const to = linkTarget(m[5]);
      out.push(
        !to ? (
          <Fragment key={key}>{m[0]}</Fragment>
        ) : to.external ? (
          <a key={key} href={to.href} target="_blank" rel="noreferrer" className="text-primary hover:underline">
            {inline(m[4])}
          </a>
        ) : (
          <Link key={key} href={to.href} className="text-primary hover:underline">
            {inline(m[4])}
          </Link>
        ),
      );
    } else if (m[6] !== undefined || m[7] !== undefined) {
      out.push(
        <strong key={key} className="font-semibold">
          {inline(m[6] ?? m[7])}
        </strong>,
      );
    } else {
      out.push(<em key={key}>{inline(m[8] ?? m[9])}</em>);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
