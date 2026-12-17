// A session's status trace as SVG geometry: one stepped line down its rows,
// the way Fumadocs draws its table of contents (one measured path, with a
// diagonal wherever the indent changes). Pure so it runs under `node --test`;
// app.tsx measures the rows and draws the paths.

/** A visible row, measured in its session's coordinates. */
export interface TraceRow<S extends string = string> {
  /** The line's column for the row's depth. */
  x: number;
  top: number;
  bottom: number;
  state: S;
}

export type Point = readonly [x: number, y: number];

/** A stretch of the line in one state, as a polyline. */
export interface TraceRun<S extends string = string> {
  state: S;
  points: Point[];
}

/**
 * The line down a session's rows, split into runs of one state. It starts
 * `gap` below the first row's top and ends `gap` above the last row's
 * bottom, so neighbouring sessions' lines stay apart. Where the column
 * changes it moves on a diagonal at the top of the row, 45° when the row is
 * tall enough, then runs straight down the row. Each run starts where the
 * previous one ends, so the line never breaks.
 */
export function traceRuns<S extends string>(
  rows: readonly TraceRow<S>[],
  gap: number,
): TraceRun<S>[] {
  const runs: TraceRun<S>[] = [];
  let last: Point | null = null;
  rows.forEach((row, index) => {
    const bottom = index === rows.length - 1 ? row.bottom - gap : row.bottom;
    const points: Point[] = [];
    if (!last) {
      points.push([row.x, row.top + gap]);
    } else {
      points.push(last);
      if (last[0] !== row.x) {
        const dx = Math.abs(row.x - last[0]);
        const dy = Math.min(dx, Math.max(bottom - last[1], 0));
        points.push([row.x, last[1] + dy]);
      }
    }
    points.push([row.x, bottom]);
    last = points[points.length - 1]!;
    const run = runs[runs.length - 1];
    if (run && run.state === row.state) run.points.push(...points.slice(1));
    else runs.push({ state: row.state, points });
  });
  return runs;
}

/** A polyline as SVG path data. */
export function linePath(points: readonly Point[]): string {
  return points
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${round(x)} ${round(y)}`)
    .join("");
}

export interface Wiggle {
  /** Peak offset from the line, px. */
  amplitude: number;
  /** Length of one wave, px. */
  wavelength: number;
  /** Smooth wave or sharp zigzag. */
  shape: "sine" | "zigzag";
}

/**
 * The polyline drawn as a wave or zigzag around itself, sampled every
 * pixel along its length and offset sideways. The offset tapers to nothing
 * at both ends, so the wiggle meets plain neighbouring runs on the line.
 * `phase` shifts the pattern along the line, px; stepping it through one
 * wavelength makes the wave travel.
 */
export function wigglePath(
  points: readonly Point[],
  { amplitude, wavelength, shape }: Wiggle,
  phase = 0,
): string {
  const total = lengthOf(points);
  if (total === 0) return linePath(points);
  const taper = Math.min(wavelength / 2, total / 2);
  const out: Point[] = [];
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]!;
    const [x1, y1] = points[i]!;
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (length === 0) continue;
    const [ux, uy] = [(x1 - x0) / length, (y1 - y0) / length];
    const steps = Math.max(1, Math.round(length));
    for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
      const t = (k / steps) * length;
      const s = walked + t;
      const envelope = Math.min(1, s / taper, (total - s) / taper);
      const offset =
        amplitude * envelope * wave(shape, (s - phase) / wavelength);
      // The normal on the line's left, so a wave on a vertical line swings
      // sideways the same way on every row.
      out.push([x0 + ux * t - uy * offset, y0 + uy * t + ux * offset]);
    }
    walked += length;
  }
  return linePath(out);
}

/** One period of the wave, from -1 to 1, at `cycles` along it. */
function wave(shape: Wiggle["shape"], cycles: number): number {
  const turn = cycles - Math.floor(cycles);
  if (shape === "sine") return Math.sin(turn * 2 * Math.PI);
  // A triangle wave: up a quarter, down half, up the last quarter.
  return turn < 0.25 ? turn * 4 : turn < 0.75 ? 2 - turn * 4 : turn * 4 - 4;
}

/** Total length of a polyline. */
export function lengthOf(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(
      points[i]![0] - points[i - 1]![0],
      points[i]![1] - points[i - 1]![1],
    );
  }
  return total;
}

const round = (n: number) => Math.round(n * 100) / 100;
