import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// A 'use client' file that imports a server module as a value pulls it, and
// node:crypto with it, into the client bundle, and `next build` fails. This
// scans the imports statically: from each client file, follow value imports
// (not `import type`) through the app's own modules, such as lib/view, and
// fail on reaching any of the server modules. 'use server' files (server
// actions) are a boundary the client calls over the network, so the scan
// stops there.

const ROOT = process.cwd();
const SERVER = ['lib/api', 'lib/repo', 'lib/db', 'lib/server'];
const SKIP = new Set(['node_modules', '.next', '.test-dist', 'test']);

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.') || SKIP.has(e.name)) return [];
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

// valueImports are the specifiers a file imports or re-exports as values.
function valueImports(src: string): string[] {
  const out: string[] = [];
  // import x from '…', import '…' and export { x } from '…'.
  const re = /^\s*(?:import\s+(type\s+)?(?:([^'";]*?)\s*from\s+)?|export\s+(type\s+)?([^'";]*?)\s*from\s+)['"]([^'"]+)['"]/gm;
  for (const m of src.matchAll(re)) {
    const typeOnly = m[1] ?? m[3];
    const names = m[2] ?? m[4] ?? '';
    const spec = m[5];
    if (typeOnly) continue;
    const braces = names.match(/\{([^}]*)\}/);
    const outside = names.replace(/\{[^}]*\}/, '').replace(/,/g, '').trim();
    if (braces && !outside) {
      const items = braces[1].split(',').map((s) => s.trim()).filter(Boolean);
      if (items.length && items.every((s) => s.startsWith('type '))) continue;
    }
    out.push(spec);
  }
  return out;
}

function resolve(from: string, spec: string): string | undefined {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(ROOT, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return undefined;
  for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const p = base + ext;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return undefined;
}

const rel = (p: string) => path.relative(ROOT, p).replace(/\\/g, '/').replace(/\.tsx?$/, '');

test('valueImports skips type-only imports', () => {
  const src = [
    "import type { A } from './a';",
    "import { type B, type C } from './b';",
    "import { d, type E } from './d';",
    "import f from './f';",
    "import {\n  type G,\n  h,\n} from './h';",
    "export { i } from './i';",
    "export type { J } from './j';",
  ].join('\n');
  assert.deepEqual(valueImports(src), ['./d', './f', './h', './i']);
});

test('no client component reaches a server module through value imports', () => {
  const clients = sources(ROOT).filter((f) => /^\s*['"]use client['"]/.test(fs.readFileSync(f, 'utf8')));
  assert.ok(clients.length > 0, 'found no client files; is the test running from app/?');
  const bad: string[] = [];
  for (const client of clients) {
    const seen = new Map<string, string[]>([[client, [rel(client)]]]);
    const queue = [client];
    while (queue.length) {
      const file = queue.shift()!;
      for (const spec of valueImports(fs.readFileSync(file, 'utf8'))) {
        const to = resolve(file, spec);
        if (!to || seen.has(to)) continue;
        const trail = [...seen.get(file)!, rel(to)];
        seen.set(to, trail);
        if (SERVER.includes(rel(to))) bad.push(trail.join(' -> '));
        else if (!/^\s*['"]use server['"]/.test(fs.readFileSync(to, 'utf8'))) queue.push(to);
      }
    }
  }
  assert.deepEqual(bad, [], `client files import server modules as values:\n${bad.join('\n')}`);
});
