import { NextResponse } from "next/server";
import { getSessionUser, type AuthUser } from "@/lib/auth";
import { getPlan, hasInstanceAccess } from "@/lib/billing";
import {
  appInboxFetch,
  bootstrapAppInbox,
  wakeSession,
} from "@/lib/gateway-client";
import { getInstance, type Instance } from "@/lib/store";

export async function requireChatInstance(
  id: string,
): Promise<
  { ok: true; inst: Instance; user: AuthUser } | { ok: false; response: NextResponse }
> {
  const user = await getSessionUser();
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Login required" }, { status: 401 }),
    };
  }
  const inst = await getInstance(user.id, id);
  if (!inst) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Instance not found" },
        { status: 404 },
      ),
    };
  }
  if (inst.status === "destroyed") {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Instance destroyed" },
        { status: 410 },
      ),
    };
  }
  if (!hasInstanceAccess(inst)) {
    const plan = getPlan();
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Subscription expired",
          message: `Renew for ₹${plan.priceInr} or $${plan.priceUsd}/month to chat.`,
          code: "PAYMENT_REQUIRED",
          paidUntil: inst.paidUntil || null,
        },
        { status: 402 },
      ),
    };
  }
  return { ok: true, inst, user };
}

// Health checks are network requests too. Reuse a recent successful check so
// a send involving several inbox calls doesn't probe the same daemon each time.
const HEALTH_TTL_MS = 5_000;
const healthyInboxes = new Map<string, number>();

function inboxKey(inst: Instance): string {
  return JSON.stringify([inst.id, inst.sessionId, inst.sandboxId, inst.runtime]);
}

async function inboxHealthy(inst: Instance): Promise<boolean> {
  const opts = {
    sandboxId: inst.sandboxId,
    runtime: inst.runtime || "xibecode",
  } as const;
  for (const path of ["/health", "/healthz"]) {
    try {
      const health = await appInboxFetch(inst.sessionId, path, {
        signal: AbortSignal.timeout(5_000),
      }, opts);
      if (health.ok) {
        if (healthyInboxes.size >= 500) healthyInboxes.clear();
        healthyInboxes.set(inboxKey(inst), Date.now() + HEALTH_TTL_MS);
        return true;
      }
    } catch {
      // try next path
    }
  }
  return false;
}

const inboxLocks = new Map<string, Promise<void>>();

export async function ensureInbox(inst: Instance): Promise<void> {
  if ((healthyInboxes.get(inboxKey(inst)) ?? 0) > Date.now()) return;
  const key = inst.id;
  const pending = inboxLocks.get(key);
  if (pending) {
    await pending;
    if ((healthyInboxes.get(inboxKey(inst)) ?? 0) > Date.now()) return;
    if (await inboxHealthy(inst)) return;
  }

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  inboxLocks.set(key, gate);

  try {
    if (await inboxHealthy(inst)) return;

    if (inst.runtime === "supercharge") {
      const resumed = await wakeSession(inst.sessionId, {
        sandboxId: inst.sandboxId,
        runtime: inst.runtime,
        restartDaemon: false,
      });
      if (resumed.ok && await inboxHealthy(inst)) return;
    }

    await bootstrapAppInbox(
      inst.sessionId,
      inst.sandboxId,
      inst.id,
      inst.runtime || "xibecode",
    );
    const wake = await wakeSession(inst.sessionId, {
      sandboxId: inst.sandboxId,
      runtime: inst.runtime || "xibecode",
      restartDaemon: true,
    });
    if (!wake.ok || wake.daemonOk === false) {
      console.error(`App inbox startup failed for ${inst.id}`, {
        state: wake.state,
        daemonOk: wake.daemonOk,
      });
      throw new Error(
        wake.message || "App inbox daemon failed to start. Check the instance logs for binary or startup errors.",
      );
    }

    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 750));
      if (await inboxHealthy(inst)) return;
    }

    throw new Error(
      "App inbox not reachable on :8790 after wake. Check the instance logs and verify that its CLI can run on the sandbox OS.",
    );
  } finally {
    release();
    if (inboxLocks.get(key) === gate) inboxLocks.delete(key);
  }
}

export async function proxyInbox(
  inst: Instance,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  await ensureInbox(inst);
  try {
    const response = await appInboxFetch(inst.sessionId, path, init, {
      sandboxId: inst.sandboxId,
      runtime: inst.runtime || "xibecode",
    });
    if ([502, 503, 504].includes(response.status)) healthyInboxes.delete(inboxKey(inst));
    return response;
  } catch (error) {
    healthyInboxes.delete(inboxKey(inst));
    throw error;
  }
}
