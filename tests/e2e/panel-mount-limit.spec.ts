import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { panelBody } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { seedHeaderStack } from "./personalFixtures";
import { windowShot } from "./pictures";

/**
 * The window used to hold 16 panel mounts at once and refuse the next one
 * with "Too many panels are open", so a tall stack of panels left the last
 * ones without a body. Twenty personal panels seeded across both rails, with
 * the app's own panels beside them, are mounted and drawn in their frames.
 */
const FORMER_PANEL_MOUNT_CAP = 16;
const LEFT_PANELS = 10;
const RIGHT_PANELS = 10;
const SEEDED_PANELS = Array.from(
  { length: LEFT_PANELS },
  (_, index) => `lefttop${index + 1}`,
).concat(Array.from({ length: RIGHT_PANELS }, (_, index) => `righttop${index + 1}`));

test("every panel draws when more than sixteen are on the rails", async () => {
  const userDataDir = scratchDir("infinitary-panel-mount-limit-");
  seedHeaderStack(userDataDir, "left", LEFT_PANELS, "top");
  seedHeaderStack(userDataDir, "right", RIGHT_PANELS, "top");
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1400, height: 1200 });
    for (const id of SEEDED_PANELS) {
      await expect(page.locator(`[data-side-panel="${id}"]`)).toBeAttached({ timeout: 30_000 });
    }
    // A window holds this many headers at once; each seeded panel opens in
    // turn, with its own body drawn, while the window keeps holding all
    // twenty mounts.
    for (const id of SEEDED_PANELS) {
      const collapsed: Record<string, boolean> = {
        activity: true,
        now: true,
        knowledge: true,
        automation: true,
      };
      for (const other of SEEDED_PANELS) collapsed[other] = other !== id;
      await page.evaluate(
        (collapsedPanels) =>
          window.infinitary.settings.setLayout({
            collapsedPanels,
            hiddenPanels: {},
            placements: {},
          }),
        collapsed,
      );
      await expect(panelBody(page, id).getByText(id, { exact: true })).toBeVisible({
        timeout: 30_000,
      });
    }
    await expect(page.locator("[data-frame-mount-failed]")).toHaveCount(0);
    const mounts = await page.locator("[data-frame-mount]").count();
    expect(mounts, "panel mounts held at once").toBeGreaterThan(FORMER_PANEL_MOUNT_CAP);
    if (evidence) {
      await windowShot(page, join(evidence, "after-panel-mount-cap.png"));
      writeFileSync(
        join(evidence, "after-mount-counts.json"),
        JSON.stringify(
          {
            mounts,
            formerCap: FORMER_PANEL_MOUNT_CAP,
            seeded: SEEDED_PANELS.length,
            failed: await page.locator("[data-frame-mount-failed]").count(),
            drawn: await page.locator("[data-frame-drawn]").count(),
          },
          null,
          2,
        ),
      );
    }
  } finally {
    await launched.close();
  }
});
