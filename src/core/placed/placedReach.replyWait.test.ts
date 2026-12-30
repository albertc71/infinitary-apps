import { threadWait } from "@shared/threadWait";
import { expect, it, vi } from "vitest";
import {
  api,
  connectingNow,
  gate,
  model,
  placedWorldHooks,
  said,
  updatingNow,
  world,
} from "../../../tests/helpers/placedWorld";
import { DeviceOutOfReachError } from "../connection/connection";
import { IdleLadder } from "../orchestrator/idleLadder";
import { innerFactsOf } from "../orchestrator/wakes";

// Integration budget as placedReach.test.ts: real git on both sides.
vi.setConfig({ testTimeout: 10_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });

const taskId = "t-card-wait";

/** A crewmate on the other computer whose card is up and whose turn has ended. */
async function cardUp() {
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
  return { at, home, card, readCard, wait };
}

/**
 * The computer sleeps with its connection still open: it takes no words and answers nothing, until
 * the home finds it gone and the orders it never answered fail as the connection fails them.
 */
function asleep(home: Awaited<ReturnType<typeof cardUp>>["home"]) {
  const ask = home.devices.ask.bind(home.devices);
  const unanswered: (() => void)[] = [];
  const held: string[] = [];
  const spy = vi.spyOn(home.devices, "ask").mockImplementation((device, channel, args, options) => {
    if (channel !== "inf:session:prompt" && channel !== "inf:session:steer")
      return ask(device, channel, args, options);
    held.push(channel);
    return new Promise((_resolve, reject) => {
      unanswered.push(() => reject(new DeviceOutOfReachError()));
    });
  });
  return {
    held,
    noticed: async () => {
      await home.drop();
      spy.mockRestore();
      for (const fail of unanswered) fail();
    },
  };
}

it("names the computer holding a card reply and clears the wait after reconnecting", async () => {
  const { at, home, card, readCard, wait } = await cardUp();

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

for (const busy of [false, true])
  it(`names the computer for a reply it was handed while asleep, its crewmate ${busy ? "busy" : "idle"}`, async () => {
    const { at, home, card, readCard, wait } = await cardUp();
    const turn = gate();
    if (busy) {
      model([{ held: turn.held, text: "The survey is still going." }]);
      await home.supervisor.steer.steerCrewmate(taskId, "Go on with the survey.");
      await expect.poll(() => api.openRequests()).toBe(1);
    }
    const computer = asleep(home);
    const reply = "Please include the north pier.";
    home.supervisor.cardActions.replyToCard(card.id, reply);
    await expect
      .poll(() => computer.held)
      .toEqual([busy ? "inf:session:steer" : "inf:session:prompt"]);
    expect(home.inbox.allFor(taskId)).toEqual([]);
    expect(wait()?.on).not.toBe("computer");

    await computer.noticed();
    await expect.poll(() => home.devices.inReach(at.deviceId)).toBe(false);
    expect(readCard()?.awaiting).toBe("answer");
    expect(wait()).toEqual({ on: "computer", computer: "Builder" });

    const requests = api.requests.length;
    model([{ text: "The north pier is included." }]);
    turn.open();
    await home.listen();
    await expect.poll(() => home.devices.inReach(at.deviceId)).toBe(true);
    expect(wait()?.on).not.toBe("computer");
    await expect
      .poll(() => api.requests.slice(requests).filter((request) => said(request).includes(reply)))
      .toHaveLength(1);
    await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
    expect(home.inbox.inFlight(taskId)).toEqual([]);
  });

it("leaves a reply its crewmate read before the computer went out of reach as it was", async () => {
  const { at, home, card, wait } = await cardUp();
  const answer = gate();
  model([{ held: answer.held, text: "The north pier is included." }]);
  home.supervisor.cardActions.replyToCard(card.id, "Please include the north pier.");
  await expect.poll(() => api.openRequests()).toBe(1);
  await expect.poll(() => home.inbox.inFlight(taskId)).toHaveLength(1);
  await home.drop();
  await expect.poll(() => home.devices.inReach(at.deviceId)).toBe(false);
  expect(wait()?.on).not.toBe("computer");
  answer.open();
  await home.listen();
  await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
});
