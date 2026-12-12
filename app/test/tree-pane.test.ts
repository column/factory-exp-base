import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clampWidth, maxWidth, MIN_WIDTH, paneScript, paneVar, parsePane, RAIL_WIDTH } from '../lib/tree-pane';

test('maxWidth follows the default pane clamp', () => {
  assert.equal(maxWidth(600), 360);
  assert.equal(maxWidth(1048), 440);
  assert.equal(maxWidth(3000), 640);
});

test('clampWidth keeps the pane between the minimum and the default', () => {
  assert.equal(clampWidth(100, 500), MIN_WIDTH);
  assert.equal(clampWidth(300.4, 500), 300);
  assert.equal(clampWidth(900, 500), 500);
  assert.equal(clampWidth(NaN, 500), 500);
  assert.equal(clampWidth(300, 100), MIN_WIDTH);
});

test('parsePane ignores anything malformed', () => {
  assert.deepEqual(parsePane(null), { collapsed: false });
  assert.deepEqual(parsePane(''), { collapsed: false });
  assert.deepEqual(parsePane('not json'), { collapsed: false });
  assert.deepEqual(parsePane('null'), { collapsed: false });
  assert.deepEqual(parsePane('42'), { collapsed: false });
  assert.deepEqual(parsePane('{"width":"300","collapsed":"yes"}'), { collapsed: false });
  assert.deepEqual(parsePane('{"width":-5}'), { collapsed: false });
  assert.deepEqual(parsePane('{"width":300.6,"collapsed":true}'), { width: 301, collapsed: true });
});

test('paneVar is the rail, the saved width, or the default', () => {
  assert.equal(paneVar({ collapsed: true, width: 300 }), `${RAIL_WIDTH}px`);
  assert.equal(paneVar({ collapsed: false, width: 300 }), '300px');
  assert.equal(paneVar({ collapsed: false, width: 100 }), `${MIN_WIDTH}px`);
  assert.equal(paneVar({ collapsed: false }), undefined);
});

test('paneScript applies the saved pane to <html>', () => {
  const run = (saved: string | null) => {
    const props: Record<string, string> = {};
    const dataset: Record<string, string> = {};
    const document = { documentElement: { style: { setProperty: (k: string, v: string) => (props[k] = v) }, dataset } };
    const localStorage = { getItem: () => saved };
    new Function('document', 'localStorage', paneScript())(document, localStorage);
    return { props, collapsed: 'treeCollapsed' in dataset };
  };
  assert.deepEqual(run(null), { props: {}, collapsed: false });
  assert.deepEqual(run('{"width":300}'), { props: { '--tree-pane': '300px' }, collapsed: false });
  assert.deepEqual(run('{"width":300,"collapsed":true}'), { props: { '--tree-pane': '40px' }, collapsed: true });
  assert.deepEqual(run('garbage'), { props: {}, collapsed: false });
});
