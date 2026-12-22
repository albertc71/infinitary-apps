import type { DeviceView } from "@shared/devices";
import type { InvokeResponse } from "@shared/ipc";
import { expect, test } from "vitest";
import type { SecretsView } from "../../src/shared/secrets";
import { fakeBridge } from "./bridge";
import {
  ADDRESSES,
  AIR,
  afterNextFrame,
  held,
  MINI,
  openDevices,
  selectDevice,
  shown,
} from "./devicesTab";
import { freshHome } from "./freshHome";
import { openWindow } from "./window";

/**
 * Intent: the approved fix for reviews that timed out behind Secrets reads
 * Secrets in Settings -> Devices only while a row can approve secret uses
 * (docs/devices.md); a row the captain comes back to must wait for its own
 * read, never draw the switch as it stood before they left.
 */
test("an approving computer the captain leaves and comes back to shows nothing until Secrets are read again", async () => {
  const approver: DeviceView = { ...AIR, system: "macos" };
  const home = freshHome();
  const view: SecretsView = {
    ...(home["inf:secrets:view"] as SecretsView),
    availability: "available",
    allows: "here",
    devices: [],
  };
  const bridge = fakeBridge(home);
  bridge.answer("inf:devices:list", [approver, MINI]);
  bridge.answer("inf:devices:addresses", ADDRESSES);
  bridge.answer("inf:devices:sign-ins", []);
  bridge.answer("inf:devices:nearby", { state: "off", user: null, macs: [] });
  bridge.answer("inf:secrets:shown", { shown: true });
  const reads: ReturnType<typeof held<InvokeResponse<"inf:secrets:view">>>[] = [];
  bridge.answer("inf:secrets:view", () => {
    const read = held<InvokeResponse<"inf:secrets:view">>();
    reads.push(read);
    return read.promise;
  });
  const pick = async (id: string) => {
    await selectDevice(id);
    await shown(`[data-device-row="${id}"]`);
  };
  const drawn = async () => {
    await afterNextFrame();
    return document.querySelector("[data-phone-approvals]")?.getAttribute("data-phone-approvals");
  };
  await openWindow(bridge);
  await openDevices();
  await pick("air");
  await expect.poll(() => reads.length).toBeGreaterThan(0);
  for (const read of reads) read.resolve(view);
  await expect.poll(drawn).toBe("off");

  let before = reads.length;
  await pick("mini");
  await pick("air");
  await expect.poll(() => reads.length).toBeGreaterThan(before);
  expect(await drawn()).toBeUndefined();

  // A read still out when the row leaves again belongs to a row no longer there.
  const late = reads.slice(before);
  before = reads.length;
  await pick("mini");
  for (const read of late) read.resolve(view);
  await pick("air");
  await expect.poll(() => reads.length).toBeGreaterThan(before);
  expect(await drawn()).toBeUndefined();

  for (const read of reads.slice(before)) read.resolve(view);
  await expect.poll(drawn).toBe("off");
});
