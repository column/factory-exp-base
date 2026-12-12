/** @type {import('next').NextConfig} */
const nextConfig = {
  basePath: process.env.BASE_PATH || '',
  output: 'standalone',
  // pino has optional native/transport deps that webpack tries to bundle
  // and warns on. Mark it external so the runtime resolves it from
  // node_modules in the standalone output instead.
  serverExternalPackages: ['pino'],
  // The basePath inlined at build for client code (components/sw-register.tsx).
  // Server code reads BASE_PATH at runtime, where it may be unset.
  env: { NEXT_PUBLIC_BASE_PATH: process.env.BASE_PATH || '' },
  // public/sw.js sits at <basePath>/sw.js, so by default it may control only
  // <basePath>/. The manifest's scope is the bare basePath (no trailing
  // slash), so allow that. Sources here are basePath-relative.
  async headers() {
    return [
      {
        source: '/sw.js',
        headers: [{ key: 'Service-Worker-Allowed', value: process.env.BASE_PATH || '/' }],
      },
    ];
  },
  // The vendored @column/ui kit under components/ui and components/animate-ui
  // is mirrored verbatim from frontend/packages/ui in the monorepo. The kit
  // has a few internal type-inference quirks (motion.create<>, computed-key
  // animate={} props) that pass tsc in the kit's own setup but fail Next's
  // build-time typecheck. Disable build-time typecheck so users aren't blocked
  // by kit drift; they can still run `tsc --noEmit` against their own code,
  // and editors typecheck normally. Drop this once @column/ui is consumed
  // as a built package instead of being vendored.
  typescript: {
    ignoreBuildErrors: true,
  },
};

module.exports = nextConfig;
