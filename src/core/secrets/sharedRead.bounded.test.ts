import { expect, it } from "vitest";
import { sharedRead } from "./sharedRead";

/**
 * The rule, from the approved fix for the Secrets page that jammed key reads
 * ("let only one Settings refresh run at a time"): however many ask, one read
 * runs at a time, everyone is answered, and no one gets a read that began
 * before they asked. Every order of asks and read ends up to `EVENTS` long
 * runs on the real code.
 */
const EVENTS = 8;
type Event = "ask" | "ends" | "fails";

const flush = () => new Promise<void>((done) => setImmediate(done));

function orders(length: number): Event[][] {
  if (length === 0) return [[]];
  return orders(length - 1).flatMap((order) =>
    (["ask", "ends", "fails"] as const)
      // An end with no read running is no event.
      .filter((event) => event === "ask" || running(order))
      .map((event) => [...order, event]),
  );
}

/** Whether a read runs after `order`, worked out from the rule and not from the code. */
function running(order: readonly Event[]): boolean {
  let reading = false;
  let waiting = false;
  for (const event of order) {
    if (event === "ask") {
      if (reading) waiting = true;
      else reading = true;
    } else {
      reading = waiting;
      waiting = false;
    }
  }
  return reading;
}

it(`answers every ask with a read begun after it, one at a time, in every order of ${EVENTS} events`, async () => {
  const all = orders(EVENTS);
  await Promise.all(
    all.map(async (order) => {
      const where = order.join(" ");
      let clock = 0;
      let atOnce = 0;
      let most = 0;
      let end: ((fails: boolean) => void) | undefined;
      const read = sharedRead(() => {
        const began = ++clock;
        most = Math.max(most, ++atOnce);
        return new Promise<number>((resolve, reject) => {
          end = (fails) => {
            atOnce -= 1;
            end = undefined;
            if (fails) reject(new Error(String(began)));
            else resolve(began);
          };
        });
      });
      const asks: { asked: number; began?: number }[] = [];
      const ask = () => {
        const one: (typeof asks)[number] = { asked: ++clock };
        asks.push(one);
        read().then(
          (began) => {
            one.began = began;
          },
          (error: Error) => {
            one.began = Number(error.message);
          },
        );
      };
      for (const event of order) {
        if (event === "ask") ask();
        else {
          expect(end, where).toBeDefined();
          end?.(event === "fails");
        }
        await flush();
      }
      while (end) {
        end(false);
        await flush();
      }
      expect(most, where).toBe(1);
      for (const { asked, began } of asks) expect(began, where).toBeGreaterThan(asked);
    }),
  );
});

/**
 * The second rule, from INF-1109 (the displayed result of a change must stay
 * current) under the same fix: once a change makes a running read out of date,
 * the next ask waits behind no such read, and reads of one version still run
 * one at a time. `old` ends the oldest running read and `new` the newest.
 */
const CHANGES = 6;
type Step = "ask" | "change" | "old" | "new";

function steps(length: number): Step[][] {
  if (length === 0) return [[]];
  return steps(length - 1).flatMap((before) =>
    (["ask", "change", "old", "new"] as const).map((step) => [...before, step]),
  );
}

it(`starts a read of its own for an ask after a change, in every order of ${CHANGES} steps`, async () => {
  await Promise.all(
    steps(CHANGES).map(async (order) => {
      const where = order.join(" ");
      let clock = 0;
      let version = 0;
      const reads: { version: number; end: () => void }[] = [];
      const read = sharedRead(
        () => {
          const began = ++clock;
          expect(
            reads.filter((one) => one.version === version),
            where,
          ).toEqual([]);
          return new Promise<number>((resolve) => {
            const one = {
              version,
              end: () => {
                reads.splice(reads.indexOf(one), 1);
                resolve(began);
              },
            };
            reads.push(one);
          });
        },
        () => version,
      );
      const asks: { asked: number; began?: number }[] = [];
      for (const step of order) {
        if (step === "change") version += 1;
        else if (step === "ask") {
          const one: (typeof asks)[number] = { asked: ++clock };
          asks.push(one);
          void read().then((began) => {
            one.began = began;
          });
          await flush();
          expect(
            reads.filter((running) => running.version === version),
            where,
          ).toHaveLength(1);
        } else (step === "old" ? reads[0] : reads.at(-1))?.end();
        await flush();
      }
      while (reads.length) {
        reads[0]?.end();
        await flush();
      }
      for (const { asked, began } of asks) expect(began, where).toBeGreaterThan(asked);
    }),
  );
});
