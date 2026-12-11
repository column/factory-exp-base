'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

const FOLDED = 'factory-panel-folded';

// PanelTabs switches a side panel between its views, such as an agent's
// chat and its notebook. Every view stays mounted, so a chat's frame keeps
// its place while the notebook is open. With foldable, the views fold
// away under the tabs, leaving what's above them (an agent's brief); the
// choice is kept in this browser, and picking a tab unfolds them.
export function PanelTabs({
  views,
  initial,
  header,
  foldable,
}: {
  views: { value: string; label: string; body: React.ReactNode }[];
  initial?: string;
  header?: React.ReactNode;
  foldable?: boolean;
}) {
  const [tab, setTab] = useState(views.some((v) => v.value === initial) ? initial! : views[0].value);
  const [folded, setFolded] = useState(false);
  useEffect(() => {
    if (!foldable) return;
    try {
      setFolded(localStorage.getItem(FOLDED) === '1');
    } catch {
      // storage is off: start unfolded
    }
  }, [foldable]);
  const fold = (f: boolean) => {
    setFolded(f);
    try {
      localStorage.setItem(FOLDED, f ? '1' : '0');
    } catch {
      // kept for this panel only
    }
  };
  return (
    <>
      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v);
          if (folded) fold(false);
        }}
        className="border-b px-4 py-2"
      >
        <div className="flex items-center gap-3">
          <TabsList variant="line" className="h-7">
            {views.map((v) => (
              <TabsTrigger key={v.value} value={v.value}>
                {v.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {header}
          {foldable ? (
            <button
              type="button"
              onClick={() => fold(!folded)}
              className="ml-auto inline-flex items-center gap-1 text-paragraph-sm text-muted-foreground hover:text-foreground"
            >
              {folded ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
              {folded ? 'Show' : 'Brief only'}
            </button>
          ) : null}
        </div>
      </Tabs>
      {views.map((v) => (
        <div key={v.value} className={v.value === tab && !folded ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          {v.body}
        </div>
      ))}
    </>
  );
}
