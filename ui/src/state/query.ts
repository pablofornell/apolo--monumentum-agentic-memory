// Reads from the server for a view. Old data stays in place while new data comes, so nothing jumps.
import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { ApiError } from "../api/client";
import { link, remembered, version } from "./app";

export interface Query<T> {
  readonly data: T | undefined;
  readonly error: ApiError | null;
  readonly loading: boolean;
  refresh(): Promise<void>;
}
/**
 * `key` tells what is read. `null`: nothing. A new key removes the old data, except with `keep` (for filters of a list).
 * `remember`: a name. The last answer for each key shows until the new one is here.
 * Changes on the server read again and keep the same rows, so scroll and selection stay.
 */
export function useQuery<T extends object>(key: () => string | null, load: () => Promise<T>, opt: { keep?: boolean; remember?: string } = {}): Query<T> {
  const [store, setStore] = createStore<{ v?: T }>({});
  const [error, setError] = createSignal<ApiError | null>(null);
  const [loading, setLoading] = createSignal(false);
  // The route is one signal: without this memo, each step in it would read again.
  const now = createMemo(key);
  let turn = 0;
  /** The number of the read that is in view. Slow answers can come in a different order: an older one never replaces a newer one. */
  let done = 0;
  let shown: string | null = null;
  async function run() {
    const k = untrack(now);
    const mine = ++turn;
    if (k !== shown) done = mine - 1;
    const name = opt.remember && k !== null ? `${opt.remember} ${k}` : null;
    const old = name && k !== shown ? remembered.get(name) : undefined;
    if (old) setStore("v", structuredClone(old) as never);
    else if (k !== shown && !opt.keep) setStore("v", undefined);
    if (k !== shown) setError(null);
    shown = k;
    if (k === null) return void setLoading(false);
    setLoading(true);
    try {
      const v = await untrack(load);
      // Not "only the newest": with a slow server and many events, no answer would ever be the newest.
      if (mine <= done) return;
      done = mine;
      if (name) remembered.set(name, structuredClone(v));
      setStore("v", reconcile(v as never, { key: "id" }));
      setError(null);
    } catch (e) {
      if (mine === turn) {
        const x = e instanceof ApiError ? e : new ApiError("internal", String(e));
        // Old data stays when a read fails, but not data that somebody deleted.
        if (x.code === "not_found") (setStore("v", undefined), name && remembered.delete(name));
        setError(x);
      }
    }
    if (mine === turn) setLoading(false);
  }
  createEffect(on([now, version], () => void run()));
  // A failed read tries again when the server is back.
  createEffect(on(link, (l) => l === "live" && untrack(error) && void run(), { defer: true }));
  onCleanup(() => (done = Infinity));
  return {
    get data() {
      return store.v;
    },
    get error() {
      return error();
    },
    get loading() {
      return loading();
    },
    refresh: run,
  };
}

/** A long list that loads the parts in view. The rows of the other parts are empty until then. */
export function usePaged<T extends { id: string }>(key: () => string, load: (offset: number, limit: number) => Promise<{ items: T[]; total: number }>, size = 100) {
  const [store, setStore] = createStore<{ rows: Record<number, T> }>({ rows: {} });
  const [total, setTotal] = createSignal<number | null>(null);
  const [error, setError] = createSignal<ApiError | null>(null);
  const now = createMemo(key);
  let turn = 0;
  let range: [number, number] = [0, size - 1];
  /** The parts that are here or on their way since the last change. */
  let have = new Set<number>();
  /** For each part: the last read that was asked, and the one that is in view. */
  let asked = new Map<number, number>();
  let done = new Map<number, number>();
  /** Reads up to this one are of a different list. */
  let floor = 0;
  let counted = 0;
  const [changed, setChanged] = createSignal(0);
  async function part(n: number) {
    const mine = ++turn;
    have.add(n);
    asked.set(n, mine);
    try {
      const { items, total: all } = await untrack(() => load(n * size, size));
      if (mine <= floor || mine < (done.get(n) ?? 0)) return;
      done.set(n, mine);
      batch(() => {
        if (mine > counted) (counted = mine), setTotal(all);
        setError(null);
        setStore("rows", produce((rows) => {
          for (let i = 0; i < size; i++) {
            if (items[i]) rows[n * size + i] = items[i]!;
            else delete rows[n * size + i];
          }
        }));
        setChanged((c) => c + 1);
      });
    } catch (e) {
      if (mine <= floor || mine !== asked.get(n)) return;
      have.delete(n);
      setError(e instanceof ApiError ? e : new ApiError("internal", String(e)));
    }
  }
  const parts = () => {
    const out: number[] = [];
    for (let n = Math.floor(range[0] / size); n * size <= Math.max(range[1], 0); n++) out.push(n);
    return out;
  };
  const fill = () => parts().forEach((n) => have.has(n) || void part(n));
  createEffect(
    on([now, version], ([k], old) => {
      have = new Set();
      if (old && old[0] !== k) {
        // A different list. The old rows must not stay: a click, or the first row that opens itself, would be of the wrong list.
        [floor, counted] = [turn, turn];
        asked = new Map();
        done = new Map();
        range = [0, size - 1];
        batch(() => (setStore("rows", reconcile({})), setTotal(null), setError(null), setChanged((c) => c + 1)));
      }
      fill();
    }),
  );
  createEffect(on(link, (l) => l === "live" && untrack(error) && fill(), { defer: true }));
  onCleanup(() => (floor = Infinity));
  return {
    row: (i: number): T | undefined => store.rows[i],
    /** The place of an item in the rows that are here. -1: not here. */
    find(id: string): number {
      changed();
      const all = total() ?? 0;
      for (const [i, x] of Object.entries(unwrap(store.rows))) if (x.id === id && Number(i) < all) return Number(i);
      return -1;
    },
    key: now,
    total,
    error,
    retry: fill,
    /** The list tells which rows are in view. */
    see(from: number, to: number) {
      range = [from, to];
      fill();
    },
  };
}

/** The chosen row of a paged list. The item can move when others come, and a row can be chosen before it is loaded. */
export function useSelection<T extends { id: string }>(list: ReturnType<typeof usePaged<T>>, id: () => string | null, open: (x: T) => void) {
  const [active, setActive] = createSignal(-1);
  const [wanted, setWanted] = createSignal<number | null>(null);
  createEffect(on(list.key, () => (setActive(-1), setWanted(null)), { defer: true }));
  const at = createMemo(() => {
    const a = active();
    if (a >= 0 && a < (list.total() ?? 0) && (!id() || wanted() === a || list.row(a)?.id === id())) return a;
    return id() ? list.find(id()!) : -1;
  });
  const show = (i: number) => {
    const x = list.row(i);
    setActive(i);
    setWanted(x ? null : i);
    if (x) open(x);
  };
  createEffect(() => {
    const i = wanted();
    if (i !== null && list.row(i)) untrack(() => show(i));
  });
  return { at, show };
}
