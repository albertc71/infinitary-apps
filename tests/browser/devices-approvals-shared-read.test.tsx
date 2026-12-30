import type { DeviceView } from "@shared/devices";
import type { InvokeResponse } from "@shared/ipc";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { SECRETS_WORDS, type SecretsView } from "../../src/shared/secrets";
import { fakeBridge } from "./bridge";
import { ADDRESSES, afterNextFrame, held, MINI, openDevices, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openWindow } from "./window";

/**
 * Intent: Settings -> Devices keeps one shared Secrets read for every
 * approving row while a pending switch, an error and a kept question stay on
 * the row that was pressed (docs/secrets.md).
 */
test("keeps a pending switch, an error and a kept question on the pressed row while sharing one Secrets read", async () => {
  const alice: DeviceView = {
    ...MINI,
    id: "alice",
    name: "Alice Mac",
    user: "alice",
    system: "macos",
    onThisMac: true,
    remoteLogin: undefined,
  };
  const bob: DeviceView = {
    ...MINI,
    id: "bob",
    name: "Bob Mac",
    user: "bob",
    system: "macos",
    onThisMac: true,
    remoteLogin: undefined,
  };
  const home = freshHome();
  const baseView: SecretsView = {
    ...(home["inf:secrets:view"] as SecretsView),
    availability: "available",
    allows: "here",
    devices: [
      { device: "dev-alice", label: "Alice Mac", generation: 1, code: "111-222", paired: "alice" },
      { device: "dev-bob", label: "Bob Mac", generation: 1, code: "333-444", paired: "bob" },
    ],
  };
  const questionView: SecretsView = {
    ...baseView,
    question: {
      about: { kind: "device", device: "dev-alice" },
      title: "Stop approving from Alice Mac?",
      lines: ["Alice Mac will no longer approve secret uses."],
      keep: { label: "Keep approving", pass: "keep-alice" },
      confirm: { label: "Stop approvals", pass: "stop-alice" },
    },
  };
  const bridge = fakeBridge(home);
  bridge.answer("inf:devices:list", [alice, bob]);
  bridge.answer("inf:devices:addresses", ADDRESSES);
  bridge.answer("inf:devices:sign-ins", []);
  bridge.answer("inf:devices:nearby", { state: "off", user: null, macs: [] });
  bridge.answer("inf:secrets:shown", { shown: true });
  let viewReads = 0;
  bridge.answer("inf:secrets:view", () => {
    viewReads += 1;
    return baseView;
  });
  const actions: ReturnType<typeof held<InvokeResponse<"inf:secrets:action">>>[] = [];
  bridge.answer("inf:secrets:action", () => {
    const pending = held<InvokeResponse<"inf:secrets:action">>();
    actions.push(pending);
    return pending.promise;
  });

  await openWindow(bridge);
  await openDevices();
  const aliceRow = await shown('[data-device-row="alice"]');
  const bobRow = await shown('[data-device-row="bob"]');
  const aliceSwitch = () =>
    aliceRow.querySelector<HTMLButtonElement>('[data-phone-approvals] [role="switch"]');
  const bobSwitch = () =>
    bobRow.querySelector<HTMLButtonElement>('[data-phone-approvals] [role="switch"]');
  await expect.poll(() => aliceSwitch()?.getAttribute("aria-checked")).toBe("true");
  await expect.poll(() => bobSwitch()?.getAttribute("aria-checked")).toBe("true");

  const readsBeforeChange = viewReads;
  bridge.push("inf:secrets:changed", {});
  await expect.poll(() => viewReads).toBeGreaterThan(readsBeforeChange);
  await afterNextFrame();
  expect(viewReads - readsBeforeChange).toBe(1);

  const firstClickTarget = aliceSwitch();
  if (!firstClickTarget) throw new Error("Alice switch missing");
  await userEvent.click(firstClickTarget);
  await expect.poll(() => actions.length).toBe(1);
  await expect.poll(() => aliceSwitch()?.getAttribute("aria-busy")).toBe("true");
  expect(bobSwitch()?.getAttribute("aria-busy")).toBeNull();

  actions[0]?.reject(new Error("unavailable"));
  await expect.poll(() => aliceRow.textContent).toContain(SECRETS_WORDS.unavailable);
  expect(bobRow.textContent).not.toContain(SECRETS_WORDS.unavailable);
  await expect.poll(() => aliceSwitch()?.getAttribute("aria-busy")).toBeNull();

  const secondClickTarget = aliceSwitch();
  if (!secondClickTarget) throw new Error("Alice switch missing");
  await userEvent.click(secondClickTarget);
  await expect.poll(() => actions.length).toBe(2);
  actions[1]?.resolve(questionView);
  await expect.poll(() => aliceRow.querySelector('[data-secret-question="device"]')).not.toBeNull();
  expect(bobRow.querySelector('[data-secret-question="device"]')).toBeNull();

  const keepButton = Array.from(aliceRow.querySelectorAll("button")).find(
    (button) => button.textContent === "Keep approving",
  );
  if (!keepButton) throw new Error("Keep approving button missing");
  await userEvent.click(keepButton);
  await expect.poll(() => actions.length).toBe(3);
  await expect.poll(() => aliceRow.querySelector('[data-secret-question="device"]')).toBeNull();
  expect(bobSwitch()?.getAttribute("aria-busy")).toBeNull();
  actions[2]?.resolve(baseView);
  await afterNextFrame();
  expect(aliceRow.querySelector('[data-secret-question="device"]')).toBeNull();
});
