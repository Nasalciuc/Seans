import { createServer, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import next from 'next';
import { contentPolicy } from './csp.ts';

const port = Number(process.env.PORT ?? 3000);
const opsPort = Number(process.env.OPS_PORT ?? 9090);

/** One line of JSON per event, like the other services. */
const log = (level: 'info' | 'error', msg: string, extra: object = {}) =>
  process.stdout.write(
    `${JSON.stringify({ level, time: new Date().toISOString(), service: 'web', ...extra, msg })}\n`,
  );

const app = next({ dev: false, dir: fileURLToPath(new URL('..', import.meta.url)) });
await app.prepare();
const handle = app.getRequestHandler();

const server = createServer((request, response) => {
  addPolicy(response);
  handle(request, response).catch((error: Error) => {
    log('error', 'request failed', { err: error.stack });
    response.destroy();
  });
});

/**
 * Holds an HTML page back until it is whole, then sends it with the policy made for it. What
 * the answer is, and not what was asked for, decides. Anything else goes through untouched.
 */
function addPolicy(response: ServerResponse): void {
  const chunks: Buffer[] = [];
  const { writeHead, flushHeaders, write, end } = response;
  const isPage = () =>
    !response.headersSent && String(response.getHeader('content-type')).startsWith('text/html');
  // Node itself calls writeHead with the first byte, so the real one must be back by then.
  const send = <T>(method: (...args: never[]) => T, args: unknown[]): T => {
    Object.assign(response, { writeHead, flushHeaders, write, end });
    return Reflect.apply(method, response, args);
  };

  response.writeHead = (status: number, ...rest: unknown[]) => {
    response.statusCode = status;
    // Before the headers there can be a message, a plain text.
    const headers = rest.find((value) => typeof value === 'object') ?? {};
    for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
    return response;
  };
  response.flushHeaders = () => {
    if (!isPage()) send(flushHeaders, []);
  };
  response.write = (...args: unknown[]) => {
    if (!isPage()) return send(write, args);
    chunks.push(Buffer.from(args[0] as Uint8Array));
    return true;
  };
  response.end = (...args: unknown[]) => {
    const [last] = args;
    if (!isPage()) return send(end, args);
    if (typeof last === 'string' || last instanceof Uint8Array) chunks.push(Buffer.from(last));
    const page = Buffer.concat(chunks);
    if (page.length === 0) return send(end, []);

    const { header, refused } = contentPolicy(page.toString('utf8'));
    if (refused.length > 0) log('error', 'inline scripts without a fingerprint', { refused });
    response.setHeader('content-security-policy', header);
    response.setHeader('content-length', page.length);
    return send(end, [page]);
  };
}

let stopping = false;
const ops = createServer((request, response) => {
  const ready = request.url === '/live' || (request.url === '/ready' && !stopping);
  response.writeHead(ready ? 200 : 503).end();
}).listen(opsPort);

server.listen(port, () => log('info', 'web started', { port }));

process.once('SIGTERM', () => {
  stopping = true;
  log('info', 'web stopping');
  // Keep answering while the proxy finds out, then finish what is in progress.
  setTimeout(() => {
    ops.close();
    server.close(() => process.exit(0));
    server.closeIdleConnections();
  }, 3000);
});
