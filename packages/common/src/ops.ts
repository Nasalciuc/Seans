import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { Logger } from './logger.js';
import { registry } from './metrics.js';

/**
 * Health and metrics on a port of their own, which is never published.
 *
 * - `/live`: the process answers. If not, it gets restarted.
 * - `/ready`: it can take work. Shared dependencies are left out on purpose: if Postgres is
 *   down, taking every instance out of rotation at once would only turn "some things fail"
 *   into "nothing answers".
 *
 * Fails if the port is taken: a service nobody can check must not start.
 */
export async function startOpsServer(options: {
  port: number;
  isReady: () => boolean;
  logger: Logger;
}): Promise<Server> {
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: string, type = 'text/plain') =>
      res.writeHead(status, { 'content-type': type }).end(body);

    if (req.url === '/live') return reply(200, 'ok');
    if (req.url === '/ready') {
      return options.isReady() ? reply(200, 'ok') : reply(503, 'not ready');
    }
    if (req.url === '/metrics') {
      return reply(200, await registry.metrics(), registry.contentType);
    }
    return reply(404, 'not found');
  });
  server.listen(options.port);
  await once(server, 'listening');
  server.on('error', (err) => options.logger.error({ err }, 'ops server failed'));
  return server;
}
