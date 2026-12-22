import { expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { RootKeys, sha256 } from "./custody";
import { UseJournal } from "./journal";

/**
 * Intent: the approved fix for reviews that timed out behind Secrets ("speed
 * up ... disk syncs") under INF-1105's durable journal: lines asked for
 * together share one write, and every line whose append answered reads back
 * whole and in the order asked, a deletion between them included. Every order
 * of `STEPS` asks runs on the real journal and a real file.
 */
const STEPS = 5;
/** Ask for a new use, end the oldest open one, delete history, or let every ask so far finish. */
type Step = "use" | "end" | "delete" | "wait";

function orders(length: number): Step[][] {
  if (length === 0) return [[]];
  return orders(length - 1).flatMap((order) =>
    (["use", "end", "delete", "wait"] as const)
      .filter((step) => {
        const open =
          order.filter((one) => one === "use").length - order.filter((one) => one === "end").length;
        if (step === "end") return open > 0;
        // Waiting twice, or before anything was asked, is no other order.
        return step !== "wait" || (order.length > 0 && order.at(-1) !== "wait");
      })
      .map((step) => [...order, step]),
  );
}

it(`reads back every line in the order asked, in every order of ${STEPS} asks`, async () => {
  const root = await RootKeys.open(disposableCustody(), { initialize: true, hasRecords: false });
  if (typeof root === "string") throw new Error(root);
  const all = orders(STEPS);
  const one = async (order: Step[]) => {
    const where = order.join(" ");
    const dir = scratchDir("secrets-journal-batch-");
    const journal = await UseJournal.open(dir, root);
    let kept: { request: string; state: string }[] = [];
    let asked: Promise<unknown>[] = [];
    let uses = 0;
    for (const step of order) {
      if (step === "wait") {
        await Promise.all(asked);
        asked = [];
      } else if (step === "use") {
        const request = `use-${++uses}`;
        kept.push({ request, state: "waiting" });
        asked.push(
          journal.append({
            kind: "requested",
            request,
            intent: `intent-${request}`,
            inputDigest: sha256(request),
            digest: sha256(`checked ${request}`),
            secrets: ["review-key"],
            program: "/bin/sh",
            reason: "Review one action",
            rule: "ask",
          }),
        );
      } else if (step === "end") {
        // A deletion is refused while a use is open, so an open use is always still listed.
        const use = kept.find(({ state }) => state === "waiting");
        if (!use) throw new Error(where);
        use.state = "denied";
        asked.push(journal.append({ kind: "ended", request: use.request, state: "denied" }));
      } else {
        const busy = kept.some(({ state }) => state === "waiting");
        if (!busy) kept = [];
        asked.push(
          journal.clear().then((answer) => expect(answer, where).toBe(busy ? "busy" : "cleared")),
        );
      }
    }
    await Promise.all(asked);
    const listed = (from: UseJournal) =>
      from.history().map(({ request, state }) => ({ request, state }));
    expect(listed(journal), where).toEqual(kept);
    const reopened = await UseJournal.open(dir, root);
    expect(reopened.broken, where).toBe(false);
    // Opening ends a use that was still waiting.
    expect(listed(reopened), where).toEqual(
      kept.map((use) => (use.state === "waiting" ? { ...use, state: "invalidated" } : use)),
    );
  };
  const next = all.values();
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (const order of next) await one(order);
    }),
  );
});
