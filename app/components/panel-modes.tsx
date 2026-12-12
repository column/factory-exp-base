'use client';

import { useEffect, useRef, useState } from 'react';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { dialogs, ignored } from '@/lib/shortcuts';

export type Mode = { value: string; label: string; body: React.ReactNode };

// PanelModes shows one view of a side panel at a time: an agent's brief,
// chat, activity or notebook, say. 1 to 9 pick a mode unless the page's
// keys are held (lib/shortcuts.ts ignored: focus in a field or the chat's
// frame, or a dialog other than the side panel open), and the last mode is kept per panel (key) in
// this browser; initial, from the page's ?tab=, wins over it. A mode mounts
// the first time it's shown and stays mounted, so the chat's frame keeps
// its place while another mode is up. Remount it (key it) for another
// panel or ?tab=.
export function PanelModes({ modes, storageKey, initial }: { modes: Mode[]; storageKey: string; initial?: string }) {
  const valid = (v?: string | null) => (v && modes.some((m) => m.value === v) ? v : undefined);
  const [mode, setMode] = useState(valid(initial) ?? modes[0].value);
  const [seen, setSeen] = useState(() => new Set([mode]));
  const key = `factory-mode:${storageKey}`;
  const keyRef = useRef(key);
  keyRef.current = key;

  const pick = (v: string) => {
    setMode(v);
    setSeen((s) => (s.has(v) ? s : new Set(s).add(v)));
    try {
      localStorage.setItem(keyRef.current, v);
    } catch {
      // kept for this panel only
    }
  };

  useEffect(() => {
    if (valid(initial)) return;
    try {
      const kept = valid(localStorage.getItem(key));
      if (kept) pick(kept);
    } catch {
      // storage is off
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
      if (ignored(document.activeElement as HTMLElement | null, !!document.querySelector(dialogs()))) return;
      const m = modes[Number(e.key) - 1];
      if (!m) return;
      e.preventDefault();
      pick(m.value);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modes.map((m) => m.value).join()]);

  return (
    <>
      <Tabs value={mode} onValueChange={pick} className="border-b px-4 py-2">
        <TabsList variant="line" className="h-7">
          {modes.map((m, i) => (
            <TabsTrigger key={m.value} value={m.value} title={String(i + 1)}>
              {m.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {modes.map((m) =>
        seen.has(m.value) ? (
          <div key={m.value} className={m.value === mode ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
            {m.body}
          </div>
        ) : null,
      )}
    </>
  );
}
