import 'reflect-metadata';
import { createLogger } from '@seans/common/logger';
import { runService } from '@seans/common/service';
import { serviceOptions } from './catalog.module.js';
import { readConfig } from './config.js';

const config = readConfig();
const logger = createLogger({
  service: 'catalog',
  level: config.LOG_LEVEL,
  pretty: config.NODE_ENV === 'development',
});

await runService({ ...serviceOptions(config, logger), name: 'catalog', opsPort: config.OPS_PORT });
