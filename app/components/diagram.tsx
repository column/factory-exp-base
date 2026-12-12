'use client';

import { useEffect, useId, useState } from 'react';

import { sanitizeSvg, svgDataUri } from '@/lib/briefing';

// SvgDiagram draws an SVG a doc holds inline, sanitized, as an image, so
// nothing in it can run or reach the page.
export function SvgDiagram({ svg, alt = 'Diagram' }: { svg: string; alt?: string }) {
  const clean = sanitizeSvg(svg);
  if (!clean) return <Unreadable what="SVG" source={svg} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={svgDataUri(clean)} alt={alt} className="max-w-full rounded-md border bg-background p-2" />;
}

// MermaidDiagram draws a ```mermaid block. Mermaid loads only when a doc
// has one; it runs in strict mode with plain-text labels, and its SVG goes
// through the same sanitizer and image as any other.
export function MermaidDiagram({ code }: { code: string }) {
  const id = `mermaid-${useId().replace(/[^\w-]/g, '')}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false } });
        const out = await mermaid.render(id, code);
        if (live) setSvg(sanitizeSvg(out.svg));
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [id, code]);
  if (failed || svg === '') return <Unreadable what="Mermaid diagram" source={code} />;
  if (svg === null) return <div className="h-24 animate-pulse rounded-md bg-muted" aria-label="Drawing the diagram" />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={svgDataUri(svg)} alt="Diagram" className="max-w-full rounded-md border bg-background p-2" />;
}

function Unreadable({ what, source }: { what: string; source: string }) {
  return (
    <div className="space-y-1">
      <p className="text-paragraph-sm text-muted-foreground">This {what} couldn’t be drawn; here is its source.</p>
      <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-[12px] leading-relaxed">{source}</pre>
    </div>
  );
}
