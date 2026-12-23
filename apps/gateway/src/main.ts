import 'reflect-metadata';
import { createLogger } from '@seans/common/logger';
import { runService } from '@seans/common/service';
import { readConfig } from './config.js';
import { serviceOptions } from './gateway.module.js';

const config = readConfig();
const logger = createLogger({
  service: 'gateway',
  level: config.LOG_LEVEL,
  pretty: config.NODE_ENV === 'development',
});

await runService({ ...serviceOptions(config, logger), name: 'gateway', opsPort: config.OPS_PORT });
