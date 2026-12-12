import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { swSwitch } from '../lib/sw-switch';

// public/sw.js is a plain script; it exports its logic when loaded as a
// CommonJS module. Tests run from .test-dist/test.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sw = require(path.join(__dirname, '../../public/sw.js')) as {
  VERSION: string;
  navigationInit: (r: { mode: string; method: string }) => RequestInit | null;
};

test('sw re-fetches GET navigations with credentials and manual redirects', () => {
  assert.deepEqual(sw.navigationInit({ mode: 'navigate', method: 'GET' }), {
    credentials: 'include',
    redirect: 'manual',
  });
});

test('sw leaves every other request alone', () => {
  for (const mode of ['cors', 'no-cors', 'same-origin']) {
    assert.equal(sw.navigationInit({ mode, method: 'GET' }), null);
  }
  // A POST navigation would lose its body if re-fetched by URL.
  assert.equal(sw.navigationInit({ mode: 'navigate', method: 'POST' }), null);
});

test('sw VERSION is not off', () => {
  assert.notEqual(sw.VERSION, 'off');
});

test('swSwitch: ?sw=off turns it off and remembers', () => {
  assert.deepEqual(swSwitch('?sw=off', null), { off: true, store: 'off' });
  assert.deepEqual(swSwitch('?task=1&sw=off', 'off'), { off: true, store: 'off' });
});

test('swSwitch: ?sw=on turns it back on and forgets', () => {
  assert.deepEqual(swSwitch('?sw=on', 'off'), { off: false, store: 'on' });
});

test('swSwitch: no param follows what is stored', () => {
  assert.deepEqual(swSwitch('', 'off'), { off: true, store: null });
  assert.deepEqual(swSwitch('?task=1', null), { off: false, store: null });
  assert.deepEqual(swSwitch('?sw=maybe', null), { off: false, store: null });
});
