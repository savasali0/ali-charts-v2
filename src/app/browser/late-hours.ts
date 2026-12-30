import type { Engine } from '../../shared/engine.ts';
import type { TilesInfo } from '../archive/tiles.ts';
import type { Recordings } from './idb.ts';
import type { FeedsOut } from './protocol.ts';
import type { HistoryColumn, HistoryRows } from './history-import.ts';

type LateWord = Extract<FeedsOut, { type: 'late' }>;

const LATE_FIRST_MS = 800, LATE_AGAIN_MS = 2_500, LATE_MOST_MS = 8_000;

/** Hours of the recorded history that arrive after the engine is running: into it and its recordings, and the page told to redraw. */
export class LateHours {
  on = false;
  #from = Infinity; #to = -Infinity; #found: { tiles: TilesInfo | null; hourBooks: boolean } | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null; #saidAt = -Infinity; #again = LATE_AGAIN_MS;
  constructor(private readonly engine: Engine, private readonly tell: (word: LateWord) => void) {}

  begin(): void { this.on = true; }
  addColumns(kept: Recordings, columns: HistoryColumn[]): number {
    const taken = this.engine.lateColumns(columns);
    for (const { inst, step, column } of taken) kept.columns.save(inst, column, step);
    return taken.length;
  }
  addRows(kept: Recordings, rows: HistoryRows): number {
    const count = kept.importRows(rows);
    this.engine.lateRows(rows);
    return count;
  }
  landed(hour: number): void { this.#from = Math.min(this.#from, hour); this.#to = Math.max(this.#to, hour + 3_600_000); this.#soon(); }
  found(tiles: TilesInfo | null, hourBooks: boolean): void { this.#found = { tiles, hourBooks }; this.#soon(); }
  #soon(): void { this.#timer ??= setTimeout(() => this.say(), Math.max(LATE_FIRST_MS, this.#saidAt + this.#again - performance.now())); }
  say(): void {
    if (this.#timer) clearTimeout(this.#timer); this.#timer = null;
    const any = this.#to > this.#from, found = this.#found;
    if (!any && !found) return;
    if (this.#saidAt > -Infinity) this.#again = Math.min(LATE_MOST_MS, this.#again * 2);
    this.#saidAt = performance.now();
    this.tell({ type: 'late', from: any ? this.#from : 0, to: any ? this.#to : 0, ...(found ?? {}) });
    this.#from = Infinity; this.#to = -Infinity; this.#found = null;
  }
}
