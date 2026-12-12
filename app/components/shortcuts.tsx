'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { focusTree, moveTreeFocus } from '@/components/factory-tree';
import { PANELS } from '@/components/param-link';
import { toggleTree } from '@/components/tree-pane';
import { CommandDialog, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { ignored, KEYS, step, type Action, type Item, type Seq } from '@/lib/shortcuts';

// OURS marks the palette and the ? dialog, which the guard lets keys past.
const OURS = 'factory-shortcuts';
// A dialog open that isn't ours or the side panel holds the keys.
const OTHER_DIALOG = `[role=dialog]:not(.${OURS}):not([data-side-panel]), [role=alertdialog]`;

// Shortcuts are the page's keys (lib/shortcuts.ts has them): cmd or ctrl-k
// searches items, g c, g i and g t go places, j and k walk the tree, Esc
// closes the side panel, [ folds the tree and ? lists them. Nothing shows
// until a key opens it.
export function Shortcuts({ items }: { items: Item[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const seq = useRef<Seq>({});

  const run = (a: Action) => {
    // Over the key list, keys but cmd or ctrl-k wait for it to close.
    if (help && a !== 'palette') return false;
    if (a === 'palette') {
      setHelp(false);
      setPalette((o) => !o);
    } else if (a === 'help') setHelp(true);
    else if (a === 'chief') router.push('/');
    else if (a === 'inbox') router.push('/inbox');
    else if (a === 'tree') focusTree();
    else if (a === 'next' || a === 'prev') moveTreeFocus(a === 'next' ? 1 : -1) || focusTree();
    else if (a === 'collapse') toggleTree();
    else if (a === 'close') {
      // As the tree's root: drop the panel's params.
      const p = new URLSearchParams(params);
      if (![...PANELS, 'project'].some((k) => p.has(k))) return false;
      for (const k of [...PANELS, 'project']) p.delete(k);
      router.push(p.size ? `${pathname}?${p}` : pathname, { scroll: false });
    }
    return true;
  };
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || ignored(document.activeElement as HTMLElement | null, !!document.querySelector(OTHER_DIALOG))) {
        seq.current = {};
        return;
      }
      const next = step(seq.current, e, Date.now());
      seq.current = next.seq;
      if (next.action && runRef.current(next.action) !== false) e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <CommandDialog open={palette} onOpenChange={setPalette} className={OURS} showCloseButton={false} title="Search">
        <CommandInput />
        <CommandList>
          {items.map((it) => (
            <CommandItem
              key={it.kind + it.href}
              value={`${it.name} ${it.kind} ${it.href}`}
              onSelect={() => {
                setPalette(false);
                router.push(it.href, { scroll: false });
              }}
            >
              <span className="truncate">{it.name}</span>
              <span className="ml-auto shrink-0 font-normal text-muted-foreground">{it.kind}</span>
            </CommandItem>
          ))}
        </CommandList>
      </CommandDialog>
      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent className={`${OURS} max-w-xs gap-0 p-4`} showCloseButton={false}>
          <DialogTitle className="sr-only">Keys</DialogTitle>
          <Table>
            <TableBody>
              {KEYS.map(([k, what]) => (
                <TableRow key={k}>
                  <TableCell>
                    <Kbd>{k}</Kbd>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{what}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DialogContent>
      </Dialog>
    </>
  );
}
