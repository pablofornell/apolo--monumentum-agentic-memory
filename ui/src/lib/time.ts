// Time as text. All functions get "now", so a view can follow one clock and a test can move it.
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function date(at: number): string {
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
export function clockTime(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
export const dateTime = (at: number) => `${date(at)}, ${clockTime(at)}`;
/** `2026-12-27` → `27 Dec`. */
export function shortDay(day: string): string {
  const [, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]}`;
}

/** The size of a time span with one unit: `40 min`, `5 h`, `12 days`, `3 months`. */
export function span(ms: number): string {
  const n = Math.max(0, ms);
  if (n < HOUR) return `${Math.max(1, Math.floor(n / MINUTE))} min`;
  if (n < DAY) return `${Math.floor(n / HOUR)} h`;
  const days = Math.floor(n / DAY);
  if (days < 90) return days === 1 ? "1 day" : `${days} days`;
  if (days < 730) return `${Math.round(days / 30.4)} months`;
  return `${Math.floor(days / 365.25)} years`;
}
export const ago = (at: number, now: number) => (now - at < MINUTE ? "now" : `${span(now - at)} ago`);
/** `5 days left`, or `expired 2 days ago`. */
export const left = (until: number, now: number) => (until > now ? `${span(until - now)} left` : `expired ${span(now - until)} ago`);

/** `Today`, `Yesterday`, or the date: the titles of a log. */
export function dayTitle(at: number, now: number): string {
  const start = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(at)) / DAY);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : date(at);
}
/** The value of an `<input type="date">`, and back. The time is the end of that day, so the item stays until the day is over. */
export function toDateInput(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function fromDateInput(v: string): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(v);
  if (!m) return null;
  const at = new Date(+m[1]!, +m[2]! - 1, +m[3]!, 23, 59, 59, 999).getTime();
  return Number.isFinite(at) ? at : null;
}
