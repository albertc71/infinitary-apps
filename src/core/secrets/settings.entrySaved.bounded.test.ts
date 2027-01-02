import { entrySaved, SECRETS_WORDS, type SecretEntryInput } from "@shared/secrets";
import { expect, it, vi } from "vitest";
import type { GiveConnections } from "./give";
import { ask, fixture, scriptFolder } from "./settingsTestKit";

// Intent: issue #4040. Settings reads a save as good exactly when Secrets wrote
// this value, whatever the status line says and whatever else changes Secrets
// before the answer is read: a save read as failed asks for the value again and
// then refuses it, and a refused one read as good loses it.
//
// A bounded check on the real SecretsSettings, its sealed store and
// `entrySaved`. Bound: four saves, each written and each refused, with every
// order of up to two of the five events below between the write and the
// answer's read: 248 saves. Whether a value was written is read from the store
// itself. The connection that holds a copy, custody and the confirmation are
// stand-ins.

vi.setConfig({ testTimeout: 60_000 });

const SAVES = ["add", "add, always allowed", "replace", "replace, held by a connection"] as const;
const EVENTS = ["card answered", "other action", "replaced", "forgotten", "other refused"] as const;
type Event = (typeof EVENTS)[number];
const ORDERS: readonly (readonly Event[])[] = [
  [],
  ...EVENTS.map((one) => [one]),
  ...EVENTS.flatMap((first) => EVENTS.map((second) => [first, second])),
];
const COPY = "notes-copy";
const OTHER = "release-key";

const connections = {
  holding: (refs: readonly string[]) => (refs.includes(COPY) ? [{ name: "Notes" }] : []),
  restart: async () => {},
} as unknown as GiveConnections;

async function home() {
  const options = { canConfirm: true, joined: { connections: () => connections } };
  const f = fixture(options);
  const w = await scriptFolder();
  await f.put(OTHER);
  // The store's own record: reading the page instead would take the intercepted answer.
  const record = async (ref: string) =>
    (await f.owner().metadata()).find((entry) => entry.ref === ref);
  const save = async (ref: string, over: Partial<SecretEntryInput> = {}) => {
    const now = await record(ref);
    const input: SecretEntryInput = {
      ref,
      label: ref,
      value: "invented-value",
      environment: "",
      expectedVersion: now?.version ?? 0,
      expectedRevision: now?.revision ?? null,
      ...over,
    };
    return { input, answer: await f.settings.put(input) };
  };
  let asked = 0;
  const happens: Record<Event, (ref: string) => Promise<unknown>> = {
    "card answered": async () => {
      asked += 1;
      await ask(f, w, `task-${asked}`, `use-${asked}`, ["/bin/sh", w.script], OTHER);
      await f.click(SECRETS_WORDS.deny, f.up().at(-1));
    },
    "other action": () => f.settings.action({ kind: "cancel-use", request: "none" }),
    replaced: (ref) => save(ref),
    forgotten: (ref) => f.owner().forgetSecret(ref),
    "other refused": () => save(OTHER, { expectedVersion: 9 }),
  };
  return { f, options, record, save, happens };
}

it("reads a save as good exactly when Secrets wrote it, whatever happens before the answer is read", async () => {
  const { f, options, record, save, happens } = await home();
  const wrong: unknown[] = [];
  let saves = 0;
  for (const kind of SAVES)
    for (const refused of [false, true])
      for (const order of ORDERS) {
        saves += 1;
        const adds = kind.startsWith("add");
        const ref = `key-${saves}`;
        if (!adds) await save(ref);
        if (kind === "replace, held by a connection") {
          const version = (await record(ref))?.version ?? 0;
          await f.owner().putSecret(COPY, COPY, Buffer.from("invented-value"), {
            source: { ref, version },
          });
        }
        const before = await record(ref);
        // A new secret is refused where nobody could ever allow its use, a replacement once it is stale.
        options.canConfirm = !(adds && refused);
        let wrote: boolean | undefined;
        const view = f.settings.view.bind(f.settings);
        const read = vi.spyOn(f.settings, "view").mockImplementationOnce(async () => {
          wrote = (await record(ref))?.revision !== before?.revision;
          options.canConfirm = true;
          for (const event of order) await happens[event](ref);
          return view();
        });
        const { input, answer } = await save(ref, {
          ...(adds ? { ref: undefined } : {}),
          ...(kind === "add, always allowed" ? { alwaysAllowed: true } : {}),
          ...(!adds && refused ? { expectedVersion: 7 } : {}),
        });
        read.mockRestore();
        if (wrote !== !refused || entrySaved(input, answer) !== wrote)
          wrong.push({ kind, refused, order, wrote, message: answer.message, saved: answer.saved });
        for (const one of [ref, COPY]) await f.owner().forgetSecret(one);
      }
  expect(wrong).toEqual([]);
  expect(saves).toBe(4 * 2 * (1 + 5 + 25));
});
