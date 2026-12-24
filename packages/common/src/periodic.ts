import type { Logger } from './logger.js';

const MAX_PAUSE_MS = 30_000;

/**
 * Background work that repeats: one run at a time, never on the exact same second on every
 * instance, and slower while it keeps failing.
 */
export class Periodic {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> = Promise.resolve();
  private stopped = false;
  private failures = 0;

  constructor(
    private readonly name: string,
    private readonly intervalMs: number,
    private readonly work: () => Promise<unknown>,
    private readonly logger: Logger,
  ) {}

  start(): this {
    this.running = this.tick();
    return this;
  }

  /** Waits for the run in progress, so nothing is cut in half when the process stops. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private async tick(): Promise<void> {
    try {
      await this.work();
      this.failures = 0;
    } catch (error) {
      this.failures += 1;
      this.logger.warn({ err: error, job: this.name, failures: this.failures }, 'job failed');
    }
    if (this.stopped) return;
    const backoff = this.intervalMs * 2 ** Math.min(this.failures, 10);
    const pause =
      this.failures > 0
        ? Math.min(backoff, Math.max(MAX_PAUSE_MS, this.intervalMs))
        : this.intervalMs;
    this.timer = setTimeout(
      () => {
        this.running = this.tick();
      },
      pause * (0.9 + Math.random() * 0.2),
    );
  }
}
