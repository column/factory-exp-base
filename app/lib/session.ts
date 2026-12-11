import { headers } from 'next/headers';

// Identity headers stamped by internalappsproxy on every inbound user→app
// request. Local dev uses LOCAL_USER / LOCAL_USER_GROUPS / LOCAL_USER_DISPLAY_NAME as fallbacks.
//
// Returns null when no identity is available — typically `npm run dev`
// outside the proxy without LOCAL_USER set. Render a fallback state rather
// than throwing so a freshly-scaffolded app doesn't 500 on first load.
export type Session = {
  user: string;
  userGroups: string[];
  displayName?: string;
};

export async function getCurrentSession(): Promise<Session | null> {
  const h = await headers();

  const user = h.get('x-column-user') ?? process.env.LOCAL_USER;
  if (!user) {
    return null;
  }

  const groupsHeader = h.get('x-column-user-groups');
  const groupsSource = groupsHeader ?? process.env.LOCAL_USER_GROUPS ?? '';
  const userGroups = groupsSource
    .split(',')
    .map((g) => g.trim())
    .filter((g) => g.length > 0);

  const displayName =
    h.get('x-column-display-name') ?? process.env.LOCAL_USER_DISPLAY_NAME ?? undefined;

  return { user, userGroups, displayName: displayName || undefined };
}
