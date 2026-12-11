'use client';

import { useState } from 'react';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

// PanelTabs switches a side panel between its views, such as an agent's
// chat and its notebook. Every view stays mounted, so a chat's frame keeps
// its place while the notebook is open.
export function PanelTabs({
  views,
  initial,
  header,
}: {
  views: { value: string; label: string; body: React.ReactNode }[];
  initial?: string;
  header?: React.ReactNode;
}) {
  const [tab, setTab] = useState(views.some((v) => v.value === initial) ? initial! : views[0].value);
  return (
    <>
      <Tabs value={tab} onValueChange={setTab} className="border-b px-4 py-2">
        <div className="flex items-center gap-3">
          <TabsList variant="line" className="h-7">
            {views.map((v) => (
              <TabsTrigger key={v.value} value={v.value}>
                {v.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {header}
        </div>
      </Tabs>
      {views.map((v) => (
        <div key={v.value} className={v.value === tab ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          {v.body}
        </div>
      ))}
    </>
  );
}
