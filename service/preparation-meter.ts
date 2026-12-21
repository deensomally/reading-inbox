import type { DatabaseSync } from "node:sqlite";
import type { LocalPhase } from "./qwen.ts";
import { day, used, preparationError } from "./preparation-store.ts";
import { FeedError } from "./types.ts";

export interface BackgroundPermit {
  signal: AbortSignal;
  validate(): void;
  phase(name: LocalPhase): void;
  promote(): void;
}

// Only a leased job can run the meter. Reserve one second at a time before
// inference, and settle to elapsed time on every exit. A process crash can
// leave at most the last slice reserved, never a charge for downtime.
export class PreparationMeter implements BackgroundPermit {
  private readonly abort = new AbortController();
  readonly signal = this.abort.signal;
  private timer?: ReturnType<typeof setTimeout>;
  private start?: number;
  private last = 0;
  private cutoff = 0;
  private booked = 0;
  private current: LocalPhase = "generate";
  private phases = { generate: 0, shorten: 0, review: 0 };
  private promoted = false;
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly limitMs: number;
  private readonly valid: () => boolean;
  private readonly owner: string;

  constructor(
    db: DatabaseSync,
    owner: string,
    now: () => number,
    minutes: number,
    valid: () => boolean,
  ) {
    this.db = db;
    this.owner = owner;
    this.now = now;
    this.limitMs = minutes * 60000;
    this.valid = valid;
  }
  get phaseName() {
    if (this.start === undefined && !this.promoted) return "queued";
    return this.current === "review" ? "checking" : "generating";
  }
  cancel() {
    if (!this.promoted)
      this.abort.abort(new FeedError("cancelled", preparationError, 409));
  }
  validate() {
    if (this.promoted) return;
    this.signal.throwIfAborted();
    if (!this.valid()) throw new FeedError("cancelled", preparationError, 409);
    if (this.start !== undefined && this.now() >= this.cutoff)
      throw new FeedError(
        "allowance",
        "Background time is used up for today.",
        409,
      );
  }
  private addTime(time: number) {
    time = Math.min(time, this.cutoff);
    this.phases[this.current] += Math.max(0, time - this.last);
    this.last = Math.max(this.last, time);
  }
  private book(ms: number) {
    if (this.start === undefined || ms === this.booked) return;
    const debit = ms - this.booked;
    this.db
      .prepare(
        `INSERT INTO preparation_days(day,ms) VALUES(?,?)
      ON CONFLICT(day) DO UPDATE SET ms=ms+?`,
      )
      .run(day(this.start), Math.max(debit, 0), debit);
    this.booked = ms;
  }
  private checkpoint() {
    this.validate();
    const now = this.now();
    const next = Math.min(now + 1000, this.cutoff);
    this.book(Math.max(this.booked, next - this.start!));
    this.timer = setTimeout(
      () => {
        try {
          this.checkpoint();
        } catch (error) {
          this.abort.abort(error);
        }
      },
      Math.max(1, next - now),
    );
    this.timer.unref();
  }
  phase(name: LocalPhase) {
    if (this.promoted) return;
    const now = this.now();
    if (this.start === undefined) {
      const available = this.limitMs - used(this.db, now);
      this.start = this.last = now;
      // Stop at the next UTC boundary too. The next tick gets a new day.
      this.cutoff = Math.min(now + available, (day(now) + 1) * 86400000);
      this.checkpoint();
    }
    this.addTime(now);
    this.current = name;
  }
  promote() {
    // A reader has joined this very Essence. Do not abort their explicit
    // request when the background time allowance expires.
    if (!this.promoted) this.finish("foreground");
    this.promoted = true;
  }
  finish(outcome: string, owns = true) {
    clearTimeout(this.timer);
    if (this.start === undefined || !owns) return;
    const end = Math.min(this.now(), this.cutoff);
    this.addTime(end);
    this.book(this.last - this.start);
    this.start = undefined;
    const { generate, shorten, review } = this.phases;
    this.db
      .prepare(
        "INSERT INTO preparation_samples(owner,finished,outcome,generate,shorten,review) VALUES(?,?,?,?,?,?)",
      )
      .run(this.owner, end, outcome, generate, shorten, review);
    this.db
      .prepare(
        `DELETE FROM preparation_samples WHERE owner=? AND seq<=(
      SELECT seq FROM preparation_samples WHERE owner=? ORDER BY seq DESC LIMIT 1 OFFSET 200)`,
      )
      .run(this.owner, this.owner);
  }
}
