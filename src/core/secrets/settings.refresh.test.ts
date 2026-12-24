import { expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { asAView } from "../askedFromAView";
import { type SealState, sha256 } from "./custody";
import { LINUX_SEALED_SECRETS } from "./fromAWindow";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings, type SecretsSettingsOptions } from "./settings";

// Intent: the approved fix for an open Settings page that jammed key reads
// until reviews timed out: "first let only one Settings refresh run at a time".
// docs/secrets.md, "One refresh at a time".

/** A home whose system check, which each refresh makes once, ends when the test says; `lately` counts the page's own. */
async function home(
  check: () => Promise<void>,
  lately?: () => void,
  more?: Partial<SecretsSettingsOptions>,
) {
  let key = "";
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir: scratchDir("secrets-refresh-"),
        custody: disposableCustody(),
        initialize,
        environment: () => ({}),
        authentication: {
          available: async () => {
            await check();
            return true;
          },
          ...(lately
            ? {
                availableLately: async () => {
                  lately();
                  return true;
                },
              }
            : {}),
          confirm: async () => true,
        },
      }),
    raise: () => {},
    withdraw: () => {},
    changed: () => {},
    ...more,
  });
  settings.registerBroker({
    id: "decision-models",
    signIn: true,
    prepare: async () => ({
      facts: {
        broker: "decision-models",
        label: "Decision model",
        destination: "https://example.invalid/v1",
        operation: "Answer a decision",
        inputDigest: sha256("jev"),
        read: true,
        secrets: { key },
        result: "The answer to the host",
      },
      run: async () => "answered",
    }),
  });
  await settings.ready(true);
  const ref = await settings.keepHidden({
    label: "Review key",
    value: Buffer.from("ts-live-invented"),
  });
  if (!ref) throw new Error("The key was not kept.");
  key = ref;
  return {
    settings,
    review: (id: string) =>
      settings.use({ id, reason: "Review one action", broker: "decision-models", input: {} }),
  };
}

it("answers a page while reviews keep using a key, reading once however many windows ask", async () => {
  let reviews = 0;
  let checks = 0;
  let checking = 0;
  let most = 0;
  let open = false;
  const f = await home(async () => {
    if (!open) return;
    checks += 1;
    most = Math.max(most, ++checking);
    // A whole review starts and ends inside every refresh, as on a busy home.
    if (reviews < 50)
      expect(await f.review(`review-${++reviews}`)).toMatchObject({ state: "completed" });
    checking -= 1;
  });
  open = true;
  const pages = await Promise.all(Array.from({ length: 4 }, () => f.settings.view()));
  expect(pages.map(({ availability }) => availability)).toEqual(Array(4).fill("available"));
  // The first window's read, then one the three that asked during it share.
  expect(checks).toBe(2);
  expect(most).toBe(1);
});

// Intent: the same fix; docs/secrets.md, "Trusted approvals": a key use does
// not start polkit's programs for every open window.
it("draws every window and approving device from the last system check, asking the system nothing", async () => {
  let fresh = 0;
  let last = 0;
  const f = await home(
    async () => {
      fresh += 1;
    },
    () => {
      last += 1;
    },
  );
  fresh = 0;
  for (const draw of [
    () => f.settings.windowStatus(),
    () => f.settings.view(),
    () => f.settings.approvals("paired-mac"),
  ]) {
    const before = last;
    await draw();
    expect(last).toBeGreaterThan(before);
  }
  expect(fresh).toBe(0);
});

// Main's rule for a sealed Linux home, "a window that cannot see a seal must not get a plain
// Unlock instead", kept now that windows share one read, whichever of them began it.
it("tells each window that shares a read only what it may know of a locked sealed copy, as one moment had it", async () => {
  let state: SealState = "user";
  let reads = 0;
  const copyLocked = async () => {
    reads += 1;
    // A key read that fails meanwhile moves the seal on.
    state = "recover";
    return true;
  };
  const { settings } = await home(async () => {}, undefined, {
    seal: { state: () => state, copyLocked, recover: async () => "changed" },
    keyringPassword: { offered: async () => true, open: async () => "unlocked" },
    controller: (device) => device === "office-laptop",
  } as Partial<SecretsSettingsOptions>);
  const from = async (view: string) => {
    const asked = () => settings.view();
    const read = await asAView(asked, { view, changes: [LINUX_SEALED_SECRETS] });
    state = "user";
    return [view, read.seal, read.copyLocked, read.keyringPassword];
  };
  const told = ["office-laptop", "user", true, true] as const;
  const untold = ["work-computer", undefined, undefined, undefined] as const;
  for (const [first, second] of [
    [untold, told],
    [told, untold],
  ] as const) {
    reads = 0;
    const asked = [first, first, second].map(([view]) => from(view));
    expect(await Promise.all(asked)).toEqual([first, first, second]);
    // The first window's read, then one the two that asked during it share.
    expect(reads).toBe(2);
  }
});
