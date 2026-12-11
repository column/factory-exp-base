// The Chief of staff page's panes, for server and client components alike.
// The tree sits on the right; a panel over the chat stops at it. The app's
// nav is 3rem wide.
const TREE = 'clamp(360px, calc((100vw - 3rem) * 0.44), 640px)';

export const TREE_WIDTH = 'w-[clamp(360px,calc((100vw_-_3rem)*0.44),640px)]';

export const overChat = { left: '3rem', right: TREE } as const;
