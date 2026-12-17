import assert from "node:assert/strict";
import { test } from "node:test";
import { lengthOf, linePath, traceRuns, wigglePath } from "./trace.ts";

test("one straight line down a session's rows, set in by the gap", () => {
  const runs = traceRuns(
    [
      { x: -4, top: 0, bottom: 28, state: "idle" },
    ],
    2,
  );
  assert.deepEqual(runs, [{ state: "idle", points: [[-4, 2], [-4, 26]] }]);
});

test("steps right and down on a 45° diagonal into a deeper column", () => {
  const [run] = traceRuns(
    [
      { x: -4, top: 0, bottom: 28, state: "idle" },
      { x: 9, top: 28, bottom: 54, state: "idle" },
      { x: 9, top: 54, bottom: 80, state: "idle" },
    ],
    2,
  );
  assert.deepEqual(run!.points, [
    [-4, 2],
    [-4, 28],
    [9, 41],
    [9, 54],
    [9, 78],
  ]);
});

test("steps back left when a deeper level ends, no steeper than the row", () => {
  const [run] = traceRuns(
    [
      { x: 27, top: 0, bottom: 26, state: "idle" },
      { x: -9, top: 26, bottom: 52, state: "idle" },
    ],
    0,
  );
  assert.deepEqual(run!.points.slice(1, 3), [
    [27, 26],
    [-9, 52],
  ]);
});

test("splits into runs by state, each starting where the last ended", () => {
  const runs = traceRuns(
    [
      { x: -4, top: 0, bottom: 28, state: "idle" },
      { x: 9, top: 28, bottom: 54, state: "running" },
      { x: 9, top: 54, bottom: 80, state: "running" },
      { x: 9, top: 80, bottom: 106, state: "error" },
    ],
    2,
  );
  assert.deepEqual(
    runs.map((r) => r.state),
    ["idle", "running", "error"],
  );
  assert.deepEqual(runs[1]!.points[0], runs[0]!.points.at(-1));
  assert.deepEqual(runs[2]!.points[0], runs[1]!.points.at(-1));
});

test("a wiggle keeps its ends on the line and swings in between", () => {
  const points = [
    [0, 0],
    [0, 40],
  ] as const;
  const d = wigglePath(points, { amplitude: 2, wavelength: 8, shape: "sine" });
  const xs = [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[1]));
  assert.equal(xs[0], 0);
  assert.equal(xs.at(-1), 0);
  assert.ok(Math.max(...xs.map(Math.abs)) > 1.5);
  assert.equal(xs.length, 41);
});

test("path data and length", () => {
  assert.equal(linePath([[0, 0], [3, 4]]), "M0 0L3 4");
  assert.equal(lengthOf([[0, 0], [3, 4], [3, 10]]), 11);
});
