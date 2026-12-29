import { threadWait } from "@shared/threadWait";
import { expect, it, vi } from "vitest";
import {
  api,
  connectingNow,
  model,
  placedWorldHooks,
  said,
  updatingNow,
  world,
} from "../../../tests/helpers/placedWorld";
import { IdleLadder } from "../orchestrator/idleLadder";
import { innerFactsOf } from "../orchestrator/wakes";

// Integration budget as placedReach.test.ts: real git on both sides.
vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });

it("names the computer holding a card reply and clears the wait after reconnecting", async () => {
  const at = await world();
  const home = at.home();
  model([
    {
      tools: [
        {
          name: "emit_card",
          args: { id: "survey", title: "Survey notes", body: "<p>Draft ready.</p>" },
        },
      ],
    },
    { text: "The card is up." },
  ]);
  const taskId = "t-card-wait";
  await at.start(taskId);
  const readCard = () => home.cards().find((card) => card.taskId === taskId);
  await expect.poll(readCard).toBeDefined();
  const card = readCard();
  if (!card) throw new Error("No survey card");
  await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
  const wait = () => {
    const record = home.tasks.get(taskId);
    const current = readCard();
    return record && current && threadWait(current, home.supervisor.postures.workPosture(record));
  };

  await home.drop();
  await expect.poll(() => home.devices.inReach(at.deviceId)).toBe(false);
  expect(wait()).toBeUndefined();
  const requests = api.requests.length;
  const reply = "Please include the north pier.";
  home.supervisor.cardActions.replyToCard(card.id, reply);
  await expect.poll(() => readCard()?.awaiting).toBe("answer");
  await expect
    .poll(() =>
      home.inbox.allFor(taskId).some((row) => innerFactsOf(row.facts)?.kind === "thread-reply"),
    )
    .toBe(true);
  expect(api.requests).toHaveLength(requests);
  expect(wait()).toEqual({ on: "computer", computer: "Builder" });
  const record = home.tasks.get(taskId);
  const awayPlace = record && home.supervisor.placement.taskPlace(record);
  if (!awayPlace) throw new Error("No placed task place");
  const heldBy = vi.spyOn(IdleLadder.prototype, "heldBy");
  const cutOffHolds = vi.spyOn(IdleLadder.prototype, "cutOffHolds");
  const taskPlace = vi.spyOn(home.supervisor.placement, "taskPlace");
  try {
    connectingNow.add(at.deviceId);
    expect(wait()?.on).not.toBe("computer");
    connectingNow.clear();
    updatingNow.add(at.deviceId);
    expect(wait()?.on).not.toBe("computer");
    updatingNow.clear();
    heldBy.mockReturnValue({
      account: "acct",
      cutOff: { class: "signed_out", since: Date.now() },
    });
    cutOffHolds.mockReturnValue(true);
    expect(wait()?.on).toBe("account");
    heldBy.mockRestore();
    cutOffHolds.mockRestore();
    taskPlace.mockReturnValue({ ...awayPlace, noNewWork: true });
    expect(wait()?.on).not.toBe("computer");
    taskPlace.mockReturnValue({ ...awayPlace, reach: "in-reach", catchingUpSince: Date.now() });
    expect(wait()?.on).not.toBe("computer");
  } finally {
    heldBy.mockRestore();
    cutOffHolds.mockRestore();
    taskPlace.mockRestore();
    updatingNow.clear();
    connectingNow.clear();
  }

  const thread = () => home.supervisor.cards.thread(card.id).messages;
  const message = thread().find((line) => line.who === "captain" && line.text === reply);
  if (!message) throw new Error("The reply was not saved");
  const answer = "The north pier is included.";
  model([
    {
      tools: [
        { name: "reply", args: { card_id: card.id, answers_message: message.id, text: answer } },
      ],
    },
    { text: "Answered." },
  ]);
  await home.listen();
  await expect.poll(() => thread().find((line) => line.text === answer)?.who).toBe("crewmate");
  expect(said(api.requests[requests])).toContain(reply);
  await expect.poll(() => home.inbox.allFor(taskId)).toEqual([]);
  await expect.poll(() => wait()?.on).not.toBe("computer");
});
