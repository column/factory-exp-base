import type { MetadataRoute } from 'next';

// The web app manifest that makes the app installable. Next's metadata
// routes aren't basePath-aware, so every URL here is prefixed by hand with
// BASE_PATH, the same build-time value next.config.js gives basePath. It's
// read per call so the tests can build it with and without one.
//
// id, start_url and scope are the bare basePath, no trailing slash: Next
// (basePath, no trailingSlash) 308s `/factory-exp/` to `/factory-exp`, which
// is outside a `/factory-exp/` scope, so Chrome showed its out-of-scope strip.
// Scope is a plain path prefix, so `/factory-exp` still covers
// `/factory-exp?task=...` and `/factory-exp/briefing`. With no basePath they
// fall back to `/`.
//
// The colors are the kit's --color-background (white) as literals: a
// manifest can't read CSS variables.
export default function manifest(): MetadataRoute.Manifest {
  const BP = process.env.BASE_PATH || '';
  const root = BP || '/';
  return {
    name: 'Factory',
    short_name: 'Factory',
    description: 'Run your factory: your chief of staff, your projects and their leads, and what needs you',
    id: root,
    start_url: root,
    scope: root,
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
