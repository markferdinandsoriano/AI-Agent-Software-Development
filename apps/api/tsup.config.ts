import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // Workspace packages are bundled (they ship TypeScript sources). Their third-party dependencies stay external and
  // load from node_modules: a bundled CommonJS module such as pino (via @aico/observability) crashes an ESM bundle
  // with "Dynamic require of ... is not supported". Each one must be a dependency of this package so it resolves.
  noExternal: [/^@aico\//],
  external: ['pino'],
});
