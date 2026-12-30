import { afterEach, describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { fixture, INPUT } from "../../../tests/helpers/settingsHome";
import type { BrokeredUse, SecretBroker } from "./brokers";
import { sha256 } from "./custody";
import { UseJournal } from "./journal";
import { ProtectedSecrets } from "./protected";
import { SecretRequests, type UseReceipt } from "./requests";

/**
 * Intent: the approved fix for reviews that timed out behind Secrets: "cancel
 * expired calls" and "skip standby waits on read-only reviews". The rule: a
 * use whose caller gave up before its key was handed over never hands it over
 * and ends cancelled; one already handed over ends as what it did.
 */
const KEY = "ts-live-invented-review-key";
const open: SecretRequests[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const requests of open.splice(0)) await requests.pauseForRecovery();
  vi.restoreAllMocks();
});

type Hooks = {
  custodyRead?: () => void;
  append?: () => void;
  prepare?: () => void;
  run?: () => void;
  act?: () => void;
};

async function home(read: boolean, hooks: Hooks, discoverable = false) {
  const custody = disposableCustody();
  const plain = custody.read;
  custody.read = async (slot, leave) => {
    hooks.custodyRead?.();
    return plain(slot, leave);
  };
  const handed: string[] = [];
  const broker: SecretBroker = {
    id: "decision-models",
    signIn: true,
    prepare: async () => {
      hooks.prepare?.();
      return {
        facts: {
          broker: "decision-models",
          label: "Decision model",
          destination: "https://example.invalid/v1",
          operation: "Answer a decision",
          inputDigest: sha256("jev"),
          read,
          secrets: { key: "review-key" },
          result: "The answer to the host",
        },
        run: async (values) => {
          handed.push(String(values.key));
          hooks.run?.();
          return "answered";
        },
      };
    },
  };
  const options = {
    dir: scratchDir("secrets-given-up-"),
    custody,
    environment: () => ({}),
    authentication: { available: async () => true, confirm: async () => true },
    brokers: [broker],
  };
  const backend = await ProtectedSecrets.open({ ...options, initialize: true });
  await backend.putSecret("review-key", "Review key", Buffer.from(KEY), { discoverable });
  vi.restoreAllMocks();
  const append = UseJournal.prototype.append;
  vi.spyOn(UseJournal.prototype, "append").mockImplementation(function (this: UseJournal, entry) {
    hooks.append?.();
    return append.call(this, entry);
  });
  const announced: UseReceipt["state"][] = [];
  const acts: string[] = [];
  const requests = new SecretRequests(
    backend,
    Date.now,
    ({ state }) => announced.push(state),
    async () => {
      acts.push(`standby ${handed.length}`);
      hooks.act?.();
    },
  );
  open.push(requests);
  const use = async (signal?: AbortSignal) => {
    const input: BrokeredUse = {
      id: "review",
      reason: "Review one action",
      broker: "decision-models",
      input: { model: "jev" },
    };
    const { request } = await requests.broker(input, false, signal);
    await vi.waitFor(() => expect(requests.settled(request)).toBeDefined());
    return requests.settled(request)?.state;
  };
  return { use, handed, announced, acts, backend, custody, requests };
}

describe("a use whose caller gives up", () => {
  for (const read of [true, false])
    it(`hands no key over after any step it gives up at, for a ${read ? "read" : "write"}`, async () => {
      const steps: ("custodyRead" | "prepare" | "act" | "run")[] = ["prepare", "run"];
      if (!read) steps.push("act");
      const at = async (step: keyof Hooks, nth: number) => {
        const hooks: Hooks = {};
        const f = await home(read, hooks);
        const caller = new AbortController();
        let seen = 0;
        let handedBefore = false;
        hooks[step] = () => {
          if (++seen !== nth) return;
          handedBefore = f.handed.length > 0;
          caller.abort();
        };
        const state = await f.use(caller.signal);
        if (!caller.signal.aborted) return false;
        const where = `${step} ${nth}`;
        expect([state, f.handed], where).toEqual(
          handedBefore ? ["completed", [KEY]] : ["cancelled", []],
        );
        for (const { state: kept } of f.backend.history()) expect(kept, where).toBe(state);
        if (step === "prepare") expect(f.backend.history(), where).toEqual([]);
        return true;
      };
      for (const step of steps) expect(await at(step, 1), step).toBe(true);
      for (const step of ["custodyRead", "append"] as const) {
        let nth = 0;
        while (await at(step, nth + 1)) nth += 1;
        expect(nth, step).toBeGreaterThan(1);
      }
    });

  it("starts nothing for a caller that gave up before it asked", async () => {
    const hooks: Hooks = {};
    const f = await home(true, hooks);
    let prepared = false;
    hooks.prepare = () => {
      prepared = true;
    };
    expect(await f.use(AbortSignal.abort())).toBe("cancelled");
    expect([prepared, f.handed]).toEqual([false, []]);
  });

  it("takes the card of a use nobody waits for any more away", async () => {
    const f = fixture();
    await f.settings.put(INPUT);
    const caller = new AbortController();
    const used = f.settings.use(
      { id: "given-up", reason: "Read my next meeting", broker: "calendar", input: {} },
      caller.signal,
    );
    await vi.waitFor(() => expect(f.cards).toHaveLength(1));
    caller.abort();
    expect(await used).toEqual({ state: "cancelled" });
    await vi.waitFor(() => expect(f.withdrawn).toContain(f.cards[0]?.id));
    expect(f.sent).toEqual([]);
  });

  // Intent: issue #2416 (docs/secrets.md): a use whose signal aborts while the
  // keyring is silent leaves ProtectedSecrets' five-minute retry wait at once,
  // both before preparation and before handover.
  it("ends a silent-keyring wait during preparation as soon as the caller gives up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const f = await home(true, {});
    let reads = 0;
    let firstReturned!: () => void;
    const waited = new Promise<void>((resolve) => {
      firstReturned = resolve;
    });
    f.custody.state = "unavailable";
    f.custody.silent = () => true;
    f.custody.read = async () => {
      reads += 1;
      firstReturned();
      return { kind: "unavailable" };
    };
    const caller = new AbortController();
    const settled = f.requests.broker(
      {
        id: "silent-prepare",
        reason: "Review one action",
        broker: "decision-models",
        input: { model: "jev" },
      },
      false,
      caller.signal,
    );
    await waited;
    // Let custodyCurrent enter its retry sleep; abort must end it without advancing timers.
    await new Promise((resolve) => setImmediate(resolve));
    caller.abort();
    expect((await settled).state).toBe("cancelled");
    expect([reads, f.handed, f.backend.history()]).toEqual([1, [], []]);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 2_000);
    expect(reads).toBe(1);
  });

  it("ends a silent-keyring wait inside custody.read as soon as the caller gives up", async () => {
    const f = await home(true, {});
    let reads = 0;
    let readBegun!: () => void;
    const begun = new Promise<void>((resolve) => {
      readBegun = resolve;
    });
    f.custody.state = "unavailable";
    f.custody.silent = () => true;
    f.custody.read = (_slot, leave) => {
      reads += 1;
      readBegun();
      return new Promise((_resolve, reject) => {
        leave?.addEventListener("abort", () => reject(leave.reason), { once: true });
      });
    };
    const caller = new AbortController();
    const settled = f.requests.broker(
      {
        id: "silent-inflight-read",
        reason: "Review one action",
        broker: "decision-models",
        input: { model: "jev" },
      },
      false,
      caller.signal,
    );
    await begun;
    caller.abort();
    expect((await settled).state).toBe("cancelled");
    expect([reads, f.handed, f.backend.history()]).toEqual([1, [], []]);
  });

  it("ends a silent-keyring wait before handover as soon as the caller gives up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const f = await home(true, {});
    const plain = f.custody.read;
    let reads = 0;
    let silentRead!: () => void;
    const entered = new Promise<void>((resolve) => {
      silentRead = resolve;
    });
    f.custody.read = async (slot, leave) => {
      reads += 1;
      if (reads === 1) return plain(slot, leave);
      f.custody.state = "unavailable";
      f.custody.silent = () => true;
      silentRead();
      return { kind: "unavailable" };
    };
    const caller = new AbortController();
    const { request } = await f.requests.broker(
      {
        id: "silent-handover",
        reason: "Review one action",
        broker: "decision-models",
        input: { model: "jev" },
      },
      false,
      caller.signal,
    );
    await entered;
    await new Promise((resolve) => setImmediate(resolve));
    caller.abort();
    await vi.waitFor(() => expect(f.requests.settled(request)?.state).toBe("cancelled"));
    expect(f.handed).toEqual([]);
    expect(f.backend.history().map(({ state }) => state)).toEqual(["cancelled"]);
    const readsAtAbort = reads;
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 2_000);
    expect(reads).toBe(readsAtAbort);
  });
});

describe("the wait for a standby computer", () => {
  it("is skipped by the app's own sign-in reading, which is announced once, at its end", async () => {
    const f = await home(true, {});
    expect(await f.use()).toBe("completed");
    expect(f.acts).toEqual([]);
    expect(f.announced).toEqual(["completed"]);
  });

  it("comes before the key is handed over for the app's own sign-in writing", async () => {
    const f = await home(false, {});
    expect(await f.use()).toBe("completed");
    expect(f.acts).toEqual(["standby 0"]);
    expect(f.handed).toEqual([KEY]);
  });

  it("comes before a read of a secret the crew can use, though a saved Always allowed starts it alone", async () => {
    const f = await home(true, {}, true);
    const authority = f.backend.authority();
    const proposal =
      authority &&
      f.backend.proposeAuthority({
        rules: authority.rules,
        devices: authority.devices,
        alwaysAllowed: ["review-key"],
      });
    if (!proposal) throw new Error("No proposal.");
    const proof = await f.backend.confirmAuthority(proposal.digest, Date.now() + 60_000, "Allow");
    expect(await f.backend.saveAuthority(proposal.authority, proof)).toBe("stored");
    expect(await f.use()).toBe("completed");
    expect(f.acts).toEqual(["standby 0"]);
    expect(f.handed).toEqual([KEY]);
  });
});
