import type { MetadataRoute } from 'next';

// The web app manifest that makes the app installable. Next's metadata
// routes aren't basePath-aware, so every URL here is prefixed by hand with
// BASE_PATH, the same build-time value next.config.js gives basePath. It's
// read per call so the tests can build it with and without one.
//
// The colors are the kit's --color-background (white) as literals: a
// manifest can't read CSS variables.
export default function manifest(): MetadataRoute.Manifest {
  const BP = process.env.BASE_PATH || '';
  return {
    name: 'Factory',
    short_name: 'Factory',
    description: 'Run your factory: your chief of staff, your projects and their leads, and what needs you',
    id: `${BP}/`,
    start_url: `${BP}/`,
    scope: `${BP}/`,
    display: 'standalone',
    background_color: '#FFFFFF',
    theme_color: '#FFFFFF',
    icons: [
      { src: `${BP}/icon.svg`, sizes: 'any', type: 'image/svg+xml' },
      { src: `${BP}/icon-192.png`, sizes: '192x192', type: 'image/png' },
      { src: `${BP}/icon-512.png`, sizes: '512x512', type: 'image/png' },
      { src: `${BP}/icon-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
