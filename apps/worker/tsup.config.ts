import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // Workspace packages are bundled (TypeScript sources); third-party dependencies stay external (each listed in
  // package.json): a bundled CommonJS module such as pino crashes an ESM bundle ("Dynamic require ... not supported").
  noExternal: [/^@aico\//],
  external: ['pino'],
});
