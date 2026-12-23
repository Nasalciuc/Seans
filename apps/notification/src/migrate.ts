import { fileURLToPath } from 'node:url';
import { runMigrations } from '@seans/common/db';

await runMigrations(fileURLToPath(new URL('../drizzle', import.meta.url)));
