/**
 * Notices when the server is frozen: Node runs JavaScript on one thread, so anything slow done
 * synchronously (reading a big folder on a network share, say) holds up every other request until
 * it finishes, and pages stop loading. A timer that should fire every TICK_MS checks how late it
 * is; when it was held up for longer than the threshold, the log says for how long and what was
 * running then (requests and background jobs), so the cause of a freeze can be found from the log.
 */
const TICK_MS = 250;
/** Finished activities are kept this long, to be named when a freeze they caused is noticed afterwards. */
const KEEP_MS = 60_000;

interface Activity {
  what: string;
  start: number;
  end: number | null;
}

export interface Stall {
  /** How long the server couldn't run anything else, in ms. */
  blockedMs: number;
  /** Requests and jobs that were running at some point during the freeze, the longest first. */
  during: { what: string; ms: number; running: boolean }[];
}

export class StallWatch {
  private readonly activities = new Set<Activity>();
  private timer: NodeJS.Timeout | null = null;
  private last = 0;

  constructor(
    private readonly report: (stall: Stall) => void,
    private readonly thresholdMs = 1000,
    private readonly now: () => number = () => performance.now(),
  ) {}

  start(): void {
    if (this.timer) return;
    this.last = this.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Marks something as running; call the returned function when it's done. */
  begin(what: string): () => void {
    const a: Activity = { what, start: this.now(), end: null };
    this.activities.add(a);
    return () => {
      a.end ??= this.now();
    };
  }

  /** Checks how late this tick is. Public for tests. */
  tick(): void {
    const now = this.now();
    const blockedMs = now - this.last - TICK_MS;
    const from = this.last;
    this.last = now;
    if (blockedMs >= this.thresholdMs) {
      const during = [...this.activities]
        .filter((a) => a.start <= now && (a.end === null || a.end > from))
        .map((a) => ({ what: a.what, ms: Math.round((a.end ?? now) - a.start), running: a.end === null }))
        .sort((a, b) => b.ms - a.ms)
        .slice(0, 10);
      this.report({ blockedMs: Math.round(blockedMs), during });
    }
    for (const a of this.activities) if (a.end !== null && now - a.end > KEEP_MS) this.activities.delete(a);
  }
}
