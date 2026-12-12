import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dialogs, ignored, paletteItems, SEQUENCE_MS, step, type Action, type KeyLike, type Seq } from '../lib/shortcuts';

// press runs keys through step, each at its time, and gives their actions.
function press(keys: [KeyLike | string, number][]): (Action | undefined)[] {
  let seq: Seq = {};
  return keys.map(([k, at]) => {
    const r = step(seq, typeof k === 'string' ? { key: k } : k, at);
    seq = r.seq;
    return r.action;
  });
}

test('g then c, i or t go places', () => {
  assert.deepEqual(press([['g', 0], ['c', 100]]), [undefined, 'chief']);
  assert.deepEqual(press([['g', 0], ['i', 100]]), [undefined, 'inbox']);
  assert.deepEqual(press([['g', 0], ['t', 100]]), [undefined, 'tree']);
});

test('a g waits SEQUENCE_MS, and another key ends the wait', () => {
  assert.deepEqual(press([['g', 0], ['c', SEQUENCE_MS]]), [undefined, 'chief']);
  assert.deepEqual(press([['g', 0], ['c', SEQUENCE_MS + 1]]), [undefined, undefined]);
  assert.deepEqual(press([['g', 0], ['x', 10], ['c', 20]]), [undefined, undefined, undefined]);
  assert.deepEqual(press([['c', 0], ['i', 10], ['t', 20]]), [undefined, undefined, undefined]);
  assert.deepEqual(press([['g', 0], ['g', 2000], ['i', 2500]]), [undefined, undefined, 'inbox']);
});

test('single keys', () => {
  assert.deepEqual(press([['j', 0], ['k', 0], ['Escape', 0], ['[', 0], ['?', 0], ['1', 0]]), [
    'next',
    'prev',
    'close',
    'collapse',
    'help',
    undefined,
  ]);
});

test('modifiers do nothing but cmd or ctrl-k', () => {
  assert.deepEqual(press([[{ key: 'k', metaKey: true }, 0]]), ['palette']);
  assert.deepEqual(press([[{ key: 'k', ctrlKey: true }, 0]]), ['palette']);
  assert.deepEqual(press([[{ key: 'K', ctrlKey: true }, 0]]), ['palette']);
  assert.deepEqual(press([[{ key: 'k', ctrlKey: true, altKey: true }, 0]]), [undefined]);
  assert.deepEqual(press([[{ key: 'j', metaKey: true }, 0], [{ key: 'j', altKey: true }, 0]]), [undefined, undefined]);
  assert.deepEqual(press([['g', 0], [{ key: 'c', ctrlKey: true }, 10]]), [undefined, undefined]);
});

test('ignored holds keys in fields, frames and other dialogs', () => {
  assert.equal(ignored({ tagName: 'INPUT' }, false), true);
  assert.equal(ignored({ tagName: 'TEXTAREA' }, false), true);
  assert.equal(ignored({ tagName: 'SELECT' }, false), true);
  assert.equal(ignored({ tagName: 'IFRAME' }, false), true);
  assert.equal(ignored({ tagName: 'DIV', isContentEditable: true }, false), true);
  assert.equal(ignored({ tagName: 'BODY' }, true), true);
  assert.equal(ignored({ tagName: 'BODY' }, false), false);
  assert.equal(ignored({ tagName: 'A' }, false), false);
  assert.equal(ignored(null, false), false);
});

test('dialogs holds keys for any dialog but the side panel and the excepted', () => {
  assert.equal(dialogs(), '[role=dialog]:not([data-side-panel]), [role=alertdialog]');
  assert.equal(
    dialogs('.factory-shortcuts'),
    '[role=dialog]:not([data-side-panel]):not(.factory-shortcuts), [role=alertdialog]',
  );
});

test('paletteItems link each to its deep link, tasks newest first', () => {
  assert.deepEqual(
    paletteItems(
      [
        { name: 'old', effort: 'ui' },
        { name: 'new', effort: '' },
      ],
      [{ name: 'ui' }],
      [{ id: 7, name: 'ui lead' }],
    ),
    [
      { name: 'ui', kind: 'project', href: '/?project=ui' },
      { name: 'ui lead', kind: 'agent', href: '/?agent=7' },
      { name: 'new', kind: 'task', href: '/?task=new&project=' },
      { name: 'old', kind: 'task', href: '/?task=old&project=ui' },
    ],
  );
});
