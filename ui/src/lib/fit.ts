// How many whole rows go into a place. A row that is cut in the middle looks like an error, so there is none.
/** The number of rows from the start that fit into `room`. */
export function fitRows(heights: number[], room: number): number {
  let used = 0;
  for (let i = 0; i < heights.length; i++) {
    used += heights[i]!;
    // Sizes of the browser are not whole numbers.
    if (used > room + 0.5) return i;
  }
  return heights.length;
}
export const clamp = (low: number, v: number, high: number) => Math.max(low, Math.min(high, v));

/**
 * The rows of a log that stay when its newest part is read again. Rows that leave that part must stay, or the log gets a
 * hole. The two parts join if they share a row, or if live events came between them. If not, the connection was lost
 * and something is missing: the old rows go.
 */
export function keepRows<T extends { id: number }>(kept: readonly T[], first: readonly T[], live: readonly T[]): { kept: T[]; joined: boolean } {
  const known = new Set(kept.map((a) => a.id));
  const [newest, oldest] = [Math.max(...known), Math.min(...first.map((a) => a.id))];
  const between = live.filter((a) => a.id > newest && a.id < oldest);
  const joined = !kept.length || !first.length || between.length > 0 || first.some((a) => known.has(a.id));
  return { kept: [...new Map([...(joined ? [...kept, ...(first.length ? between : [])] : []), ...first].map((a) => [a.id, a])).values()], joined };
}
