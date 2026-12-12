import assert from 'node:assert/strict';
import { test } from 'node:test';

import manifest from '../app/manifest';
import { shareUrl } from '../lib/share';

function withBasePath<T>(bp: string | undefined, f: () => T): T {
  const was = process.env.BASE_PATH;
  if (bp === undefined) delete process.env.BASE_PATH;
  else process.env.BASE_PATH = bp;
  try {
    return f();
  } finally {
    if (was === undefined) delete process.env.BASE_PATH;
    else process.env.BASE_PATH = was;
  }
}

test('manifest without BASE_PATH is rooted at /', () => {
  const m = withBasePath(undefined, manifest);
  assert.equal(m.name, 'Factory');
  assert.equal(m.short_name, 'Factory');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.equal(m.scope, '/');
  assert.equal(m.id, '/');
  assert.deepEqual(
    m.icons?.map((i) => i.src),
    ['/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png'],
  );
});

test('manifest prefixes start_url, scope and every icon with BASE_PATH', () => {
  const m = withBasePath('/factory-exp', manifest);
  // No trailing slash: Next 308s /factory-exp/ to /factory-exp, and the
  // start URL must not land outside the scope.
  assert.equal(m.start_url, '/factory-exp');
  assert.equal(m.scope, '/factory-exp');
  assert.equal(m.id, '/factory-exp');
  assert.ok(m.icons?.length);
  for (const i of m.icons ?? []) assert.ok(i.src.startsWith('/factory-exp/'), i.src);
  assert.ok(m.icons?.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
  assert.ok(m.icons?.some((i) => i.sizes === '192x192'));
});

test('manifest scope covers the start URL and deep links', () => {
  const m = withBasePath('/factory-exp', manifest);
  const scope = m.scope ?? '';
  for (const u of [m.start_url ?? '', '/factory-exp?task=abc', '/factory-exp/briefing', '/factory-exp/command?run=r1']) {
    assert.ok(u.startsWith(scope), `${u} outside ${scope}`);
  }
  assert.ok(!(m.start_url ?? '').endsWith('/'), 'start_url must not end in / (Next redirects it)');
});

test('shareUrl keeps the basePath, path and deep-link params', () => {
  for (const q of ['run=r1', 'turn=r1', 'agent=7&tab=notebook', 'proj=3', 'task=abc', 'project=Payments%20work', 'notebook=factory']) {
    const href = `https://internalapps.column.com/factory-exp/command?${q}`;
    assert.equal(shareUrl(href), href);
  }
  assert.equal(
    shareUrl('https://internalapps.column.com/factory-exp/?project=a&run=r1'),
    'https://internalapps.column.com/factory-exp/?project=a&run=r1',
  );
});

test('shareUrl drops the hash and Next internal _rsc param', () => {
  assert.equal(
    shareUrl('https://internalapps.column.com/factory-exp/command?project=a&_rsc=xyz#top'),
    'https://internalapps.column.com/factory-exp/command?project=a',
  );
  assert.equal(shareUrl('http://localhost:3000/?_rsc=1'), 'http://localhost:3000/');
});
