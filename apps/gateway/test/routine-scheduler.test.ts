import assert from "node:assert/strict";
import { test } from "node:test";
import { dueRoutines, tickRoutines, type RoutineTickDeps, type RoutineView } from "../src/routine-scheduler.js";

function harness(workspaces: RoutineTickDeps["workspaces"], listed: RoutineView[]) {
  const calls: string[] = [];
  const deps: RoutineTickDeps = {
    now: 1_000,
    workspaces,
    cache: new Map(),
    claimed: new Map(),
    list: async (id) => { calls.push(`list:${id}`); return listed; },
    wake: async (id) => { calls.push(`wake:${id}`); },
    arm: async (id, routineId) => { calls.push(`arm:${id}:${routineId}`); },
    run: async (id, routineId) => { calls.push(`run:${id}:${routineId}`); },
  };
  return { deps, calls };
}

test("nothing is due when there are no routines", () => {
  assert.deepEqual(dueRoutines([], 10), []);
  assert.deepEqual(dueRoutines(undefined, 10), []);
  assert.deepEqual(dueRoutines([{ id: "rtn_a", enabled: true, nextRunAt: 50 }], 10), []);
  assert.deepEqual(dueRoutines([{ id: "rtn_a", enabled: false, nextRunAt: 5 }], 10).length, 0);
});

test("a quiet workspace is not woken or run", async () => {
  const { deps, calls } = harness(
    [{ id: "sess", runtime: "supercharge", state: "paused" }],
    [{ id: "rtn_later", enabled: true, nextRunAt: 9_000 }],
  );
  const first = await tickRoutines(deps);
  assert.deepEqual(first.ran, []);
  assert.deepEqual(calls, []);
});

test("a running workspace with no due routine is only listed", async () => {
  const { deps, calls } = harness(
    [{ id: "sess", runtime: "supercharge", state: "running" }],
    [{ id: "rtn_later", enabled: true, nextRunAt: 9_000 }],
  );
  await tickRoutines(deps);
  assert.deepEqual(calls, ["list:sess"]);
});

test("a due routine wakes a paused sandbox once and does not fire twice", async () => {
  const listed: RoutineView[] = [{ id: "rtn_due", enabled: true, nextRunAt: 500 }];
  const { deps, calls } = harness([{ id: "sess", runtime: "supercharge", state: "paused" }], listed);
  deps.cache.set("sess", listed);
  const first = await tickRoutines(deps);
  const second = await tickRoutines(deps);
  assert.deepEqual(first.ran, ["rtn_due"]);
  assert.deepEqual(second.ran, []);
  assert.equal(calls.filter((call) => call.startsWith("wake:")).length, 1);
  assert.equal(calls.filter((call) => call.startsWith("run:")).length, 1);
  assert.ok(calls.indexOf("arm:sess:rtn_due") < calls.indexOf("run:sess:rtn_due"));
});

test("a failed run can be retried on the next tick", async () => {
  const listed: RoutineView[] = [{ id: "rtn_due", enabled: true, nextRunAt: 500 }];
  const { deps, calls } = harness([{ id: "sess", runtime: "supercharge", state: "running" }], listed);
  deps.run = async () => { calls.push("run"); throw new Error("busy"); };
  await tickRoutines(deps);
  await tickRoutines(deps);
  assert.equal(calls.filter((call) => call === "run").length, 2);
});

test("non-supercharge workspaces are ignored", async () => {
  const { deps, calls } = harness([{ id: "sess", runtime: "xibecode", state: "running" }], [{ id: "rtn_due", enabled: true, nextRunAt: 1 }]);
  await tickRoutines(deps);
  assert.deepEqual(calls, []);
});
