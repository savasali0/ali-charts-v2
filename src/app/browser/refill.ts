import type { Engine } from '../../shared/engine.ts';
import { COLUMN_MS } from '../../shared/recorder.ts';
import { importSince } from '../history-window.ts';
import type { Recordings } from './idb.ts';
import type { LateHours } from './late-hours.ts';
import { HOUR_MS, heldOf, importHistory, type HistorySource } from './history-import.ts';

/**
 * What the page missed while it slept, and the minutes around opening that the history service had not written yet.
 * A sleep longer than 150 s is noticed by the engine (`onMissed`). The opening minute is read again about 95 s after it closes.
 */
const OPENING_PUBLISHED_MS = 95_000;
const hourOf = (t: number): number => Math.floor(t / HOUR_MS) * HOUR_MS;
const minuteOf = (t: number): number => Math.floor(t / COLUMN_MS) * COLUMN_MS;

export class Refill {
  #owed: { from: number; to: number }[] = [];
  #opened: number | null = null;
  #running: Promise<void> | null = null;
  #retryAt = 0;
  constructor(private readonly o: { engine: Engine; late: LateHours; kept: () => Recordings | null; source: () => HistorySource | null; hours: number; retentionMs: number; ready: Promise<void>; signal?: AbortSignal }) {}

  missed(from: number, to: number): boolean { this.#owed.push({ from, to }); this.again(); return true; }
  again(): void {
    if (!(this.#owed.length || this.#opened !== null) || this.#running) return;
    const wait = this.#retryAt - Date.now();
    if (wait > 0) { this.#running = new Promise<void>(resolve => setTimeout(resolve, wait)).finally(() => { this.#running = null; this.again(); }); return; }
    this.#running = this.#run().catch(error => { console.warn('recorded history: the refill stopped:', error); }).finally(() => { this.#running = null; if (this.#owed.length || this.#opened !== null) this.again(); });
  }
  opened(at: number): void { this.#opened = at; this.again(); }

  async #run(): Promise<void> {
    await this.o.ready;
    const kept = this.o.kept(), opened = this.#opened;
    this.#opened = null;
    let filled = false;
    try {
      if (!kept) { if (opened !== null) this.#opened = opened; this.#retryAt = Date.now() + 5_000; return; }
      let cutoff = Infinity;
      if (opened !== null) {
        const close = minuteOf(opened) + COLUMN_MS;
        const wait = close + OPENING_PUBLISHED_MS - Date.now();
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        this.o.engine.beat();
        // The opening minute is read even when a later missed stretch is already queued: that stretch may start in another hour.
        try { cutoff = Math.max(cutoff === Infinity ? 0 : cutoff, await this.#read(kept, minuteOf(opened) - 2 * COLUMN_MS)); }
        catch (error) { console.warn('recorded history: the opening minute could not be read:', error); this.#opened = opened; this.#retryAt = Date.now() + 30_000; return; }
      }
      while (this.#owed.length) {
        const stretches = this.#owed.splice(0);
        const from = Math.min(...stretches.map(s => s.from));
        try { cutoff = Math.max(cutoff === Infinity ? 0 : cutoff, await this.#read(kept, from)); }
        catch (error) { console.warn('recorded history: what the page missed could not be read:', error); this.#owed.unshift(...stretches); this.#retryAt = Date.now() + 30_000; return; }
      }
      filled = cutoff < Infinity;
      if (filled) this.o.engine.refilledTo(cutoff);
    } finally {
      // A failed read leaves the gap open only until this returns. Releasing it lets live trades in the gap be kept, because history did not replace them.
      if (!filled) this.o.engine.releaseMissed();
      this.o.late.say();
    }
  }

  /** Reads history up to the minute captured before the import. Returns that minute, which is the refill cutoff. */
  async #read(kept: Recordings, from: number): Promise<number> {
    const source = this.o.source();
    if (!source) throw new Error('no history service was chosen');
    const now = Date.now(), since = Math.max(importSince(now, this.o.hours, this.o.retentionMs), hourOf(from));
    const held = heldOf(this.o.engine.heldFrom(since).columns, this.o.engine.heldFrom(since).coverage, [], kept.importedHours());
    // Hours the sleep touched are read again even if an earlier visit marked them: the minutes inside the hole may be missing.
    for (let h = since; h < now; h += HOUR_MS) held.again.add(h);
    const epoch = kept.writeEpoch();
    const done = await importHistory({
      url: source.url, ...(source.behind ? { behind: source.behind } : {}), held, since, now, budgetMs: 0, ...(this.o.signal ? { signal: this.o.signal } : {}),
      add: columns => this.o.late.addColumns(kept, columns),
      addRows: rows => this.o.late.addRows(kept, rows),
      landed: hour => this.o.late.landed(hour),
    });
    const total = done.rest ? await done.rest : done;
    if (total.error || total.failed) throw new Error(total.error ?? `${total.failed} hours could not be read`);
    if (total.read.length && !source.standIn) void kept.markImported(total.read, epoch);
    return minuteOf(now);
  }
}
