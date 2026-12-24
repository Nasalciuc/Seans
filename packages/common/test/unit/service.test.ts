import { once } from 'node:events';
import { createServer } from 'node:http';
import { Controller, Get } from '@nestjs/common';
import { UsersServiceService } from '@seans/contracts/users';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createGrpcClient, grpcServerOptions } from '../../src/grpc.js';
import { GrpcController } from '../../src/grpc-server.js';
import { InfraModule } from '../../src/infra.js';
import { registry } from '../../src/metrics.js';
import { startOpsServer } from '../../src/ops.js';
import { createService } from '../../src/service.js';
import { freePort, testLogger } from '../../src/testing.js';

/** Every answer takes this long. */
const SLOW_MS = 200;
/** Notice when a call has arrived, and when the work for it is done. */
const [arrived, done] = [vi.fn(), vi.fn()];

class SlowController {
  async getMe() {
    arrived();
    await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
    done();
    return { profile: { accountId: 'a-1', displayName: 'Ana', locale: 'ro' } };
  }
  updateMe() {}
  getProfiles() {}
}
GrpcController('UsersService', UsersServiceService)(SlowController);

const startSlow = async (port: number, onModuleInit?: () => Promise<void>) => {
  const service = await createService({
    module: {
      module: class SlowModule {},
      imports: [InfraModule.register({ name: 'slow', logger: testLogger })],
      controllers: [SlowController],
      providers: [{ provide: 'preparation', useValue: { onModuleInit } }],
    },
    logger: testLogger,
    grpc: grpcServerOptions({
      package: 'seans.users.v1',
      services: { UsersService: UsersServiceService },
      port,
    }),
    http: { port: await freePort(), trustedProxies: [] },
  });
  const client = createGrpcClient(UsersServiceService, `127.0.0.1:${port}`);
  return { service, client };
};

describe('a service', () => {
  afterEach(() => void vi.clearAllMocks());

  it('takes no calls before it is prepared for them', async () => {
    const port = await freePort();
    // With connections of its own, or its failure would be remembered by the other client too.
    const early = createGrpcClient(UsersServiceService, `127.0.0.1:${port}`, {
      'grpc.use_local_subchannel_pool': 1,
    });
    onTestFinished(() => early.close());
    const { service, client } = await startSlow(port, async () => {
      await expect(early.getMe({})).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    });
    onTestFinished(() => service.close());
    onTestFinished(() => client.close());
    expect(arrived).not.toHaveBeenCalled();
    await expect(client.getMe({})).resolves.toHaveProperty('profile');
  });

  it('finishes the calls it has before it stops', async () => {
    const { service, client } = await startSlow(await freePort());
    onTestFinished(() => client.close());
    const answer = client.getMe({});
    await vi.waitFor(() => expect(arrived).toHaveBeenCalled());
    await service.close();
    expect(done).toHaveBeenCalled();
    await expect(answer).resolves.toHaveProperty('profile');
  });

  it('measures the calls nobody waited for', async () => {
    const { service, client } = await startSlow(await freePort());
    onTestFinished(() => service.close());
    onTestFinished(() => client.close());
    // Once with all the time in the world, so that the next one finds the connection open.
    await client.getMe({});
    const impatient = client.getMe({}, { deadlineMs: SLOW_MS / 4 });
    await expect(impatient).rejects.toMatchObject({ reason: 'service_timeout' });
    await vi.waitFor(async () =>
      expect(await registry.metrics()).toMatch(
        /grpc_server_duration_seconds_count\{method="getMe",code="CANCELLED"\} 1/,
      ),
    );
  });

  it('answers in its own words also when an address cannot be read', async () => {
    class Films {
      find() {}
    }
    Controller('films')(Films);
    const find = Object.getOwnPropertyDescriptor(Films.prototype, 'find') as PropertyDescriptor;
    Get(':slug')(Films.prototype, 'find', find);
    const port = await freePort();
    const service = await createService({
      module: { module: class FilmsModule {}, controllers: [Films] },
      logger: testLogger,
      http: { port, trustedProxies: [] },
    });
    onTestFinished(() => service.close());

    for (const slug of ['%ff', 'a'.repeat(101)]) {
      const response = await fetch(`http://127.0.0.1:${port}/films/${slug}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: { code: 'invalid_request' } });
    }
  });

  it('does not start without its port, nor without the one for health checks', async () => {
    const taken = createServer().listen(0);
    onTestFinished(() => void taken.close());
    await once(taken, 'listening');
    const { port } = taken.address() as { port: number };

    await expect(startSlow(port)).rejects.toThrow();
    const ops = startOpsServer({ port, isReady: () => true, logger: testLogger });
    await expect(ops).rejects.toThrow('EADDRINUSE');
  });
});
