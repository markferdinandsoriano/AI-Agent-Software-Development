import { defineConfig } from 'vitest/config';

// The podman integration tests start real containers (install needs the npm registry): give them room.
export default defineConfig({ test: { globalSetup: ['./test/global-setup.ts'], testTimeout: 60_000, hookTimeout: 120_000, include: ['src/**/*.test.ts', 'test/**/*.test.ts'] } });
