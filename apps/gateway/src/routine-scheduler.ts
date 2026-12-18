export type RoutineView = {
  id: string;
  enabled?: boolean;
  nextRunAt?: number;
};

const routineId = /^[A-Za-z0-9_-]{1,128}$/;

/** Enabled routines whose next run time has arrived. */
export function dueRoutines(routines: RoutineView[] | undefined | null, now: number): RoutineView[] {
  if (!Array.isArray(routines)) return [];
  const out: RoutineView[] = [];
  const seen = new Set<string>();
  for (const routine of routines) {
    if (!routine || typeof routine.id !== "string" || !routineId.test(routine.id)) continue;
    if (routine.enabled !== true) continue;
    if (typeof routine.nextRunAt !== "number" || !Number.isFinite(routine.nextRunAt) || routine.nextRunAt <= 0 || routine.nextRunAt > now) continue;
    if (seen.has(routine.id)) continue;
    seen.add(routine.id);
    out.push(routine);
  }
  return out;
}

export type RoutineWorkspace = { id: string; runtime: string; state: string };

export type RoutineTickDeps = {
  now: number;
  workspaces: RoutineWorkspace[];
  cache: Map<string, RoutineView[]>;
  claimed: Map<string, number>;
  list: (id: string) => Promise<RoutineView[]>;
  wake: (id: string) => Promise<void>;
  arm: (id: string, routineId: string) => Promise<void>;
  run: (id: string, routineId: string) => Promise<void>;
};

const claimTtlMs = 6 * 60 * 60 * 1000;

/**
 * Poll registered workspaces. A paused sandbox is resumed only when a cached
 * routine is due. Each due timestamp is armed and run at most once.
 */
export async function tickRoutines(deps: RoutineTickDeps): Promise<{ ran: string[] }> {
  const ran: string[] = [];
  for (const [key, exp] of deps.claimed) if (exp <= deps.now) deps.claimed.delete(key);
  for (const ws of deps.workspaces) {
    if (ws.runtime !== "supercharge" || !ws.id) continue;
    const cached = deps.cache.get(ws.id) ?? [];
    const cachedDue = dueRoutines(cached, deps.now);
    const claimKey = (routine: RoutineView) => `${ws.id}\n${routine.id}\n${routine.nextRunAt}`;
    const pendingCached = cachedDue.filter((routine) => !deps.claimed.has(claimKey(routine)));
    const paused = ws.state === "paused";
    if (paused && pendingCached.length === 0) continue;
    if (!paused && ws.state !== "running" && ws.state !== "unknown" && cachedDue.length === 0) continue;

    let woke = false;
    let routines = cached;
    if ((paused || (ws.state !== "running" && ws.state !== "unknown")) && cachedDue.length > 0) {
      try { await deps.wake(ws.id); woke = true; }
      catch { continue; }
    }
    if (ws.state === "running" || ws.state === "unknown" || woke) {
      try {
        const listed = await deps.list(ws.id);
        routines = Array.isArray(listed) ? listed : [];
        deps.cache.set(ws.id, routines);
      } catch {
        if (!cachedDue.length) continue;
        routines = cached;
      }
    }
    const due = dueRoutines(routines, deps.now);
    if (!due.length) continue;
    if (!woke && ws.state !== "running") {
      try { await deps.wake(ws.id); woke = true; }
      catch { continue; }
    }
    for (const routine of due) {
      const key = `${ws.id}\n${routine.id}\n${routine.nextRunAt}`;
      if (deps.claimed.has(key)) continue;
      deps.claimed.set(key, deps.now + claimTtlMs);
      try {
        await deps.arm(ws.id, routine.id);
        await deps.run(ws.id, routine.id);
        ran.push(routine.id);
      } catch {
        deps.claimed.delete(key);
      }
    }
  }
  return { ran };
}

export function startRoutineScheduler(options: {
  intervalMs: number;
  tick: () => Promise<unknown>;
}): { stop: () => void } {
  const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs >= 15_000 ? options.intervalMs : 60_000;
  const timer = setInterval(() => {
    void options.tick().catch(() => undefined);
  }, intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
