import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export const TEST_ADMIN_KEY = 'test-admin-key-0123456789abcdefghijklmnop';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        // Bindings and vars come from wrangler.toml; the tests import
        // src/worker/app.ts directly with a stub in place of TanStack Start.
        main: './test/test-entry.ts',
        wrangler: { configPath: './wrangler.toml' },
        miniflare: {
          bindings: {
            ADMIN_KEY: TEST_ADMIN_KEY,
            IP_HASH_SALT: 'test-salt',
            DEFAULT_TIMEZONE: 'America/New_York',
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/apply-migrations.ts'],
    },
  };
});
