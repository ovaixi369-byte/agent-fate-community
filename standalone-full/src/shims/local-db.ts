// Local data layer for the standalone replica.
//
// The space server (server/src/actions.ts, copied verbatim) talks to
// Drizzle over SQLite. Standalone has no server, so this module provides
// a faithful in-browser implementation of exactly the Drizzle surface
// actions.ts/schema.ts use:
//   db.select([shape]).from(t).where(cond).orderBy(...).limit(n)
//   db.insert(t).values(v|[v]).onConflictDoUpdate({target,set})
//                   .onConflictDoNothing().returning([shape])
//   db.update(t).set(v).where(cond).returning([shape])
//   db.delete(t).where(cond).returning([shape])
//   eq / ne / and / inArray / asc / desc / count
//   sqliteTable / integer / text / real / index (schema.ts)
// Rows live in memory and persist to IndexedDB (localStorage fallback).
// All mutations are serialized through one promise queue, so the
// version-guarded compare-and-swap updates in actions.ts stay atomic
// (single-threaded JS + queue = no interleaved writers).

type Row = Record<string, unknown>;

export interface Column {
  __col: true;
  table: Table | null;
  key: string; // JS property name on the row
  name: string; // SQL column name
  mode?: string;
  primary: boolean;
  autoIncrement: boolean;
  notNull: boolean;
  hasDefault: boolean;
  defaultValue: unknown;
  defaultIsFn?: boolean;
}

export interface Table {
  __table: true;
  name: string;
  columns: Record<string, Column>;
  [key: string]: unknown;
}

function makeColumn(name: string, opts?: { mode?: string }): Column {
  const col: Column = {
    __col: true, table: null, key: "", name, mode: opts?.mode,
    primary: false, autoIncrement: false, notNull: false,
    hasDefault: false, defaultValue: undefined,
  };
  const api = Object.assign(col, {
    primaryKey(o?: { autoIncrement?: boolean }) {
      col.primary = true;
      col.autoIncrement = Boolean(o?.autoIncrement);
      return api;
    },
    notNull() { col.notNull = true; return api; },
    default(v: unknown) { col.hasDefault = true; col.defaultValue = v; return api; },
    $defaultFn(fn: () => unknown) { col.hasDefault = true; col.defaultValue = fn; col.defaultIsFn = true; return api; },
    references() { return api; },
    unique() { return api; },
  });
  return api as Column;
}

export function integer(name: string, opts?: { mode?: string }): Column {
  return makeColumn(name, opts);
}
export function text(name: string, opts?: { enum?: readonly string[] }): Column {
  return makeColumn(name, opts as { mode?: string });
}
export function real(name: string): Column {
  return makeColumn(name);
}
export function index(_name: string) {
  return { on: (..._cols: Column[]) => ({}) };
}

export function sqliteTable(
  name: string,
  cols: Record<string, Column>,
  _extras?: (t: Record<string, Column>) => unknown,
): Table {
  const table = { __table: true, name, columns: cols } as Table;
  for (const [key, col] of Object.entries(cols)) {
    col.key = key;
    col.table = table;
    table[key] = col;
  }
  return table;
}

// ---- conditions -------------------------------------------------------

type Cond = (row: Row) => boolean;

function norm(v: unknown): unknown {
  return v instanceof Date ? v.getTime() : v;
}
export function eq(col: Column, value: unknown): Cond {
  return (row) => norm(row[col.key]) === norm(value);
}
export function ne(col: Column, value: unknown): Cond {
  return (row) => norm(row[col.key]) !== norm(value);
}
export function inArray(col: Column, values: unknown[]): Cond {
  const set = new Set(values.map(norm));
  return (row) => set.has(norm(row[col.key]));
}
export function and(...conds: (Cond | undefined)[]): Cond {
  const list = conds.filter(Boolean) as Cond[];
  return (row) => list.every((c) => c(row));
}
export function or(...conds: (Cond | undefined)[]): Cond {
  const list = conds.filter(Boolean) as Cond[];
  return (row) => list.some((c) => c(row));
}
export function asc(col: Column) { return { col, dir: 1 as const }; }
export function desc(col: Column) { return { col, dir: -1 as const }; }
export function count() { return { __count: true as const }; }

// ---- store ------------------------------------------------------------

interface StoreShape {
  tables: Record<string, Row[]>;
  seq: Record<string, number>;
}

let store: StoreShape = { tables: {}, seq: {} };
let loaded: Promise<void> | null = null;
let queue: Promise<unknown> = Promise.resolve();

const IDB_NAME = "agent-fate-standalone";
const LS_KEY = "agent-fate-standalone-db-v1";

function serialize(): string {
  return JSON.stringify(store, (_k, v) =>
    v instanceof Date ? { $date: v.getTime() } : v);
}
function deserialize(raw: string): StoreShape {
  return JSON.parse(raw, (_k, v) =>
    v && typeof v === "object" && typeof v.$date === "number"
      ? new Date(v.$date) : v) as StoreShape;
}

let idbUsable = true;
function idbGet(): Promise<string | null> {
  return new Promise((resolve) => {
    // Android WebView under file:// can leave indexedDB.open pending
    // forever (no success/error callback) — that hung ensureLoaded and
    // the office query stayed in its loading skeleton ("重新加载中").
    // Time out and fall back to localStorage/memory.
    const timer = setTimeout(() => { idbUsable = false; resolve(null); }, 800);
    const done = (v: string | null) => { clearTimeout(timer); resolve(v); };
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onerror = () => { idbUsable = false; done(null); };
      req.onsuccess = () => {
        const tx = req.result.transaction("kv", "readonly");
        const get = tx.objectStore("kv").get("db");
        get.onsuccess = () => done((get.result as string) ?? null);
        get.onerror = () => done(null);
      };
    } catch { idbUsable = false; done(null); }
  });
}
function idbPut(value: string): Promise<void> {
  if (!idbUsable) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => { idbUsable = false; resolve(); }, 1500);
    const done = () => { clearTimeout(timer); resolve(); };
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onerror = () => { idbUsable = false; done(); };
      req.onsuccess = () => {
        const tx = req.result.transaction("kv", "readwrite");
        tx.objectStore("kv").put(value, "db");
        tx.oncomplete = () => done();
        tx.onerror = () => done();
      };
    } catch { idbUsable = false; done(); }
  });
}

export function ensureLoaded(): Promise<void> {
  if (!loaded) {
    loaded = (async () => {
      let raw = await idbGet();
      if (!raw) {
        try { raw = localStorage.getItem(LS_KEY); } catch { raw = null; }
      }
      if (raw) {
        try { store = deserialize(raw); } catch { /* start fresh */ }
      }
      if (!store.tables) store = { tables: {}, seq: {} };
    })();
  }
  return loaded;
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
function persist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const raw = serialize();
    if (idbUsable) { void idbPut(raw); }
    else { try { localStorage.setItem(LS_KEY, raw); } catch { /* quota */ } }
  }, 250);
}

/** Serialize every db operation; reads also queue behind pending writes. */
function run<T>(fn: () => T): Promise<T> {
  const p = queue.then(async () => {
    await ensureLoaded();
    return fn();
  });
  queue = p.catch(() => undefined);
  return p;
}

function rowsOf(table: Table): Row[] {
  if (!store.tables[table.name]) store.tables[table.name] = [];
  return store.tables[table.name];
}

function project(row: Row, shape?: Record<string, Column | { __count: true }>): Row {
  if (!shape) return { ...row };
  const out: Row = {};
  for (const [k, v] of Object.entries(shape)) {
    out[k] = (v as Column).__col ? row[(v as Column).key] : undefined;
  }
  return out;
}

function cmp(a: unknown, b: unknown): number {
  const x = norm(a), y = norm(b);
  if (x == null && y == null) return 0;
  if (x == null) return -1;
  if (y == null) return 1;
  if (typeof x === "number" && typeof y === "number") return x - y;
  return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
}

// ---- query builders (thenable, like Drizzle) --------------------------

class SelectBuilder implements PromiseLike<Row[]> {
  private table: Table | null = null;
  private cond: Cond | null = null;
  private orders: { col: Column; dir: number }[] = [];
  private limitN: number | null = null;
  constructor(private shape?: Record<string, Column | { __count: true }>) {}
  from(table: Table) { this.table = table; return this; }
  where(cond: Cond) { this.cond = cond; return this; }
  orderBy(...o: { col: Column; dir: number }[]) { this.orders = o; return this; }
  limit(n: number) { this.limitN = n; return this; }
  offset(_n: number) { return this; }
  private exec(): Row[] {
    const table = this.table!;
    let rows = rowsOf(table).filter((r) => !this.cond || this.cond(r));
    const shape = this.shape;
    if (shape && Object.values(shape).some((v) => (v as { __count?: boolean }).__count)) {
      const out: Row = {};
      for (const [k, v] of Object.entries(shape)) {
        out[k] = (v as { __count?: boolean }).__count ? rows.length : undefined;
      }
      return [out];
    }
    if (this.orders.length) {
      rows = [...rows].sort((a, b) => {
        for (const o of this.orders) {
          const c = cmp(a[o.col.key], b[o.col.key]) * o.dir;
          if (c !== 0) return c;
        }
        return 0;
      });
    }
    if (this.limitN != null) rows = rows.slice(0, this.limitN);
    return rows.map((r) => project(r, shape));
  }
  then<TResult1 = Row[], TResult2 = never>(
    onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return run(() => this.exec()).then(onfulfilled, onrejected);
  }
}

class InsertBuilder implements PromiseLike<Row[]> {
  private vals: Row[] = [];
  private conflict: { target: Column; set: Row } | "nothing" | null = null;
  private returningShape: Record<string, Column> | undefined;
  private wantReturning = false;
  constructor(private table: Table) {}
  values(v: Row | Row[]) { this.vals = Array.isArray(v) ? v : [v]; return this; }
  onConflictDoUpdate(o: { target: Column; set: Row }) { this.conflict = o; return this; }
  onConflictDoNothing() { this.conflict = "nothing"; return this; }
  returning(shape?: Record<string, Column>) {
    this.wantReturning = true;
    this.returningShape = shape;
    return this;
  }
  private exec(): Row[] {
    const table = this.table;
    const rows = rowsOf(table);
    const pkCols = Object.values(table.columns).filter((c) => c.primary);
    const out: Row[] = [];
    for (const v of this.vals) {
      const row: Row = {};
      for (const col of Object.values(table.columns)) {
        if (v[col.key] !== undefined) row[col.key] = v[col.key];
        else if (col.autoIncrement) {
          store.seq[table.name] = (store.seq[table.name] ?? 0) + 1;
          row[col.key] = store.seq[table.name];
        } else if (col.hasDefault) row[col.key] = col.defaultIsFn ? (col.defaultValue as () => unknown)() : col.defaultValue;
        else row[col.key] = null;
      }
      // unique conflict on any primary key column
      const clash = pkCols.length
        ? rows.find((r) => pkCols.every((c) => norm(r[c.key]) === norm(row[c.key])))
        : undefined;
      if (clash) {
        if (this.conflict === "nothing") continue;
        if (this.conflict) {
          Object.assign(clash, this.conflict.set);
          out.push(project(clash, this.returningShape));
          continue;
        }
        throw new Error(`UNIQUE constraint failed: ${table.name}`);
      }
      rows.push(row);
      // keep autoincrement ahead of explicit ids
      for (const c of pkCols) {
        if (c.autoIncrement && typeof row[c.key] === "number") {
          store.seq[table.name] = Math.max(store.seq[table.name] ?? 0, row[c.key] as number);
        }
      }
      out.push(project(row, this.returningShape));
    }
    persist();
    return this.wantReturning ? out : [];
  }
  then<TResult1 = Row[], TResult2 = never>(
    onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return run(() => this.exec()).then(onfulfilled, onrejected);
  }
}

class UpdateBuilder implements PromiseLike<Row[]> {
  private setVals: Row = {};
  private cond: Cond | null = null;
  private returningShape: Record<string, Column> | undefined;
  private wantReturning = false;
  constructor(private table: Table) {}
  set(v: Row) { this.setVals = v; return this; }
  where(cond: Cond) { this.cond = cond; return this; }
  returning(shape?: Record<string, Column>) {
    this.wantReturning = true;
    this.returningShape = shape;
    return this;
  }
  private exec(): Row[] {
    const rows = rowsOf(this.table);
    const out: Row[] = [];
    for (const r of rows) {
      if (!this.cond || this.cond(r)) {
        Object.assign(r, this.setVals);
        out.push(project(r, this.returningShape));
      }
    }
    persist();
    return this.wantReturning ? out : [];
  }
  then<TResult1 = Row[], TResult2 = never>(
    onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return run(() => this.exec()).then(onfulfilled, onrejected);
  }
}

class DeleteBuilder implements PromiseLike<Row[]> {
  private cond: Cond | null = null;
  private returningShape: Record<string, Column> | undefined;
  private wantReturning = false;
  constructor(private table: Table) {}
  where(cond: Cond) { this.cond = cond; return this; }
  returning(shape?: Record<string, Column>) {
    this.wantReturning = true;
    this.returningShape = shape;
    return this;
  }
  private exec(): Row[] {
    const rows = rowsOf(this.table);
    const kept: Row[] = [];
    const out: Row[] = [];
    for (const r of rows) {
      if (!this.cond || this.cond(r)) out.push(project(r, this.returningShape));
      else kept.push(r);
    }
    store.tables[this.table.name] = kept;
    persist();
    return this.wantReturning ? out : [];
  }
  then<TResult1 = Row[], TResult2 = never>(
    onfulfilled?: ((value: Row[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return run(() => this.exec()).then(onfulfilled, onrejected);
  }
}

export function createDb() {
  return {
    select: (shape?: Record<string, Column | { __count: true }>) => new SelectBuilder(shape),
    insert: (table: Table) => new InsertBuilder(table),
    update: (table: Table) => new UpdateBuilder(table),
    delete: (table: Table) => new DeleteBuilder(table),
  };
}

/** Direct read access for the local executor (task row lookup). */
export async function readTable(name: string): Promise<Row[]> {
  return run(() => [...(store.tables[name] ?? [])].map((r) => ({ ...r })));
}
