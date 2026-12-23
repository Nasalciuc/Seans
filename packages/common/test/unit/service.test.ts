import { once } from 'node:events';
import { createServer } from 'node:http';
import { UsersServiceService } from '@seans/contracts/users';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGrpcClient, grpcServerOptions } from '../../src/grpc.js';
import { GrpcController } from '../../src/grpc-server.js';
import { InfraModule } from '../../src/infra.js';
import { registry } from '../../src/metrics.js';
import { startOpsServer } from '../../src/ops.js';
import { createService } from '../../src/service.js';
import { freePort, testLogger } from '../../src/testing.js';

/** Every answer takes this long. */
const SLOW_MS = 200;
/** Notices when a call has arrived. */
const arrived = vi.fn();

class SlowController {
  async getMe() {
    arrived();
    await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
    return { profile: { accountId: 'a-1', displayName: 'Ana', locale: 'ro' } };
  }
  updateMe() {}
  getProfiles() {}
}
GrpcController('UsersService', UsersServiceService)(SlowController);

const startSlow = async (port: number) => {
  const service = await createService({
    module: {
      module: class SlowModule {},
      imports: [InfraModule.register({ name: 'slow', logger: testLogger })],
      controllers: [SlowController],
    },
    logger: testLogger,
    grpc: grpcServerOptions({
      package: 'seans.users.v1',
      services: { UsersService: UsersServiceService },
      port,
    }),
  });
  const client = createGrpcClient(UsersServiceService, `127.0.0.1:${port}`);
  return { service, client };
};

describe('a service', () => {
  const cleanup: (() => unknown)[] = [];
  afterEach(async () => {
    arrived.mockClear();
    for (const work of cleanup.splice(0)) await work();
  });

  it('finishes the calls it has before it stops', async () => {
    const { service, client } = await startSlow(await freePort());
    cleanup.push(() => client.close());
    const answer = client.getMe({});
    await vi.waitFor(() => expect(arrived).toHaveBeenCalled());
    await Promise.all([service.close(), expect(answer).resolves.toHaveProperty('profile')]);
  });

  it('measures the calls nobody waited for', async () => {
    const { service, client } = await startSlow(await freePort());
    cleanup.push(
      () => client.close(),
      () => service.close(),
    );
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

  it('does not start without its port, nor without the one for health checks', async () => {
    const taken = createServer().listen(0);
    cleanup.push(() => taken.close());
    await once(taken, 'listening');
    const { port } = taken.address() as { port: number };

    await expect(startSlow(port)).rejects.toThrow();
    const ops = startOpsServer({ port, isReady: () => true, logger: testLogger });
    await expect(ops).rejects.toThrow('EADDRINUSE');
  });
});
