'use client';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

// HomeTabs is the main page's left pane: the briefing, which it lands on,
// and the chat with the chief of staff. The chat stays mounted while the
// briefing shows, so switching back doesn't reload it.
export function HomeTabs({ briefing, chat }: { briefing: React.ReactNode; chat: React.ReactNode }) {
  return (
    <Tabs defaultValue="briefing" className="min-h-0 flex-1 gap-0">
      <div className="border-b px-4 py-2">
        <TabsList>
          <TabsTrigger value="briefing">Briefing</TabsTrigger>
          <TabsTrigger value="chat">Chat</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="briefing" className="min-h-0 overflow-y-auto p-4 data-[state=inactive]:hidden">
        {briefing}
      </TabsContent>
      <TabsContent value="chat" forceMount className="flex min-h-0 flex-col p-4 data-[state=inactive]:hidden">
        {chat}
      </TabsContent>
    </Tabs>
  );
}
