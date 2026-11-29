import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test';

const testEnv = env as unknown as { GO_LINKS: D1Database; TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(testEnv.GO_LINKS, testEnv.TEST_MIGRATIONS);
