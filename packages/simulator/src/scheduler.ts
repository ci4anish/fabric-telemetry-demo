import type { SimClock } from './clock';

type Task = { at: number; seq: number; run: () => unknown | Promise<unknown> };

/**
 * A small discrete-event scheduler on the injected clock: tasks run in time order (ties in the
 * order they were added), and between tasks the clock waits. With the fake clock a 67-minute
 * script runs in moments, with every timestamp literal; with the real clock it runs in real time.
 */
export class Scheduler {
  private tasks: Task[] = [];
  private seq = 0;
  private stopped = false;

  constructor(readonly clock: SimClock) {}

  at(at: Date, run: Task['run']): void {
    this.tasks.push({ at: at.getTime(), seq: this.seq++, run });
  }

  /** `run` at `from`, from + interval, … while ≤ `until`. */
  every(
    intervalMs: number,
    from: Date,
    until: Date,
    run: (at: Date) => unknown | Promise<unknown>,
  ): void {
    for (let t = from.getTime(); t <= until.getTime(); t += intervalMs) {
      const at = new Date(t);
      this.at(at, () => run(at));
    }
  }

  stop(): void {
    this.stopped = true;
  }

  /** Runs every task in order, awaiting each; returns when the last one is done or on stop(). */
  async run(): Promise<void> {
    this.tasks.sort((a, b) => a.at - b.at || a.seq - b.seq);
    while (this.tasks.length > 0 && !this.stopped) {
      const task = this.tasks.shift()!;
      await this.clock.sleepUntil(new Date(task.at));
      if (this.stopped) break;
      await task.run();
    }
  }
}
