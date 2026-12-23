import 'reflect-metadata';
import { createLogger } from '@seans/common/logger';
import { runService } from '@seans/common/service';
import { readConfig } from './config.js';
import { serviceOptions } from './rating.module.js';

const config = readConfig();
const logger = createLogger({
  service: 'rating',
  level: config.LOG_LEVEL,
  pretty: config.NODE_ENV === 'development',
});

await runService({ ...serviceOptions(config, logger), name: 'rating', opsPort: config.OPS_PORT });
