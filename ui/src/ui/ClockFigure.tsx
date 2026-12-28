// The two effects of time on one entry, in one picture: the curve is the worth (decay), and the wall is the end (expiry).
import { createMemo, Show } from "solid-js";
import type { Entry } from "../api/types";
import { clockOf, HALF_LIFE } from "../lib/clock";
import { DAY, date, span } from "../lib/time";
import { percent } from "../lib/text";
import { lifetimesOf, now } from "../state/app";

const W = 280;
const H = 72;
const BASE = H - 1;

export function ClockFigure(props: { entry: Entry }) {
  const e = () => props.entry;
  const clock = createMemo(() => clockOf(e(), now(), lifetimesOf(e().workspace)));
  const age = () => Math.max(0, (now() - e().fresh_from) / DAY);
  const half = () => HALF_LIFE[e().type] ?? null;
  /** The days from the left side to the right side. */
  const reach = createMemo(() => {
    const until = clock().until;
    const end = until === null ? 0 : (until - e().fresh_from) / DAY;
    return Math.max(end * 1.12, age() * 1.25, until === null ? (half() ?? 30) * 1.5 : 0, 1);
  });
  const x = (days: number) => (Math.min(days, reach()) / reach()) * W;
  const worth = (days: number) => (half() ? 0.5 ** (days / half()!) : 1);
  const y = (days: number) => 8 + (1 - worth(days)) * (BASE - 8);
  const wall = () => (clock().until === null ? null : (clock().until! - e().fresh_from) / DAY);
  const curve = (from: number, to: number) => Array.from({ length: 41 }, (_, i) => from + ((to - from) * i) / 40).map((d, i) => `${i ? "L" : "M"}${x(d).toFixed(1)} ${y(d).toFixed(1)}`).join("");
  const end = () => Math.min(wall() ?? reach(), reach());
  const at = () => Math.min(age(), reach());
  const label = () => `Worth ${percent(worth(age()))} now. ${clock().title}. ${clock().why}`;
  return (
    <figure class="clock" data-type={e().type}>
      <svg viewBox={`0 0 ${W} ${H + 1}`} role="img" aria-label={label()}>
        <path class="clock-past" d={`${curve(0, Math.min(at(), end()))}V${BASE}H0Z`} />
        <path class="clock-line" d={curve(0, end())} />
        <path class="clock-base" d={`M0 ${BASE}.5H${W}`} />
        <Show when={wall() !== null}><path class="clock-wall" d={`M${x(wall()!)} 2V${BASE}`} /></Show>
        <path class="clock-now" d={`M${x(at())} ${y(at())}V${BASE}`} />
        <circle class="clock-point" cx={x(at())} cy={y(at())} r="3.5" />
      </svg>
      <div class="clock-scale" aria-hidden="true">
        <span>fresh {span(now() - e().fresh_from)} ago</span>
        <span>{clock().until === null ? "no end" : date(clock().until!)}</span>
      </div>
      <figcaption>
        <strong>{clock().title}</strong>
        <span>{clock().why}</span>
        <span>{half() ? `It is worth ${percent(worth(age()))} now, and half of that in ${half()} days without use.` : "It does not lose its worth with time."}</span>
      </figcaption>
    </figure>
  );
}
