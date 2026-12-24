import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { createFastifyAdapter } from '@seans/common/http';
import { createLogger } from '@seans/common/logger';
import { readConfig } from './config.js';
import { API_PREFIX, describeApi } from './document.js';
import { GatewayModule } from './gateway.module.js';

/** Writes the API description that the web client is generated from. Starts nothing. */
const unused = 'unused';
const config = readConfig({
  AUTH_URL: unused,
  USERS_URL: unused,
  CATALOG_URL: unused,
  RATING_URL: unused,
  REDIS_STATE_URL: unused,
  ACCESS_PUBLIC_KEYS: unused,
});
const module = GatewayModule.register(config, createLogger({ service: 'gateway', level: 'warn' }));
const app = await NestFactory.create(module, createFastifyAdapter([]), {
  preview: true,
  logger: false,
});
app.setGlobalPrefix(API_PREFIX);
const target = new URL('../openapi.json', import.meta.url);
writeFileSync(target, `${JSON.stringify(describeApi(app), null, 2)}\n`);
