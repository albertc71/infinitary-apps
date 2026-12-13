import { expect, test } from "@playwright/test";
import { COMPUTER } from "../../src/shared/deviceNames";
import { scratchDir } from "../helpers/scratchDirs";
import { chooseWhereFirstMateLives } from "./firstLaunch";
import { frameGesturesDecided, panelBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { startMockProvider } from "./mockProvider";
import { panelHeaderButton, shownPanelCard, shownPanelCardBody } from "./panelCards";
import { LINK_PANEL_ID, LINK_PANEL_URLS, seedLinkPanel } from "./personalFixtures";
import { promptInput } from "./prompt";
import { clickInBody } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

/**
 * GitHub issue #883: links (`a[href]`) inside a personal panel and its panel
 * cards open in the browser under the same safe-address, admission and focus
 * gates as cards (docs/ui-plugins.md, "A frame's links"). In a remote-view
 * window, `inf:app:open-external` runs on the clicking window's own host rather
 * than on the home computer.
 */

async function installOpenExternalRecorder(
  app: LaunchedApp["app"],
): Promise<() => Promise<string[]>> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __openedExternal?: string[] }).__openedExternal = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
  return () =>
    app.evaluate(() => (globalThis as { __openedExternal?: string[] }).__openedExternal ?? []);
}

test("personal panel and panel card links open on click and Enter while unsafe, unfocused and collapsed links stay blocked", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-links-");
  seedLinkPanel(userDataDir);
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1600, height: 900 });
    const opened = await installOpenExternalRecorder(app);

    const panel = page.locator(`[data-side-panel="${LINK_PANEL_ID}"]`);
    const body = panelBody(page, LINK_PANEL_ID);
    const safeLink = body.locator('[data-link="safe"]');
    const loopbackLink = body.locator('[data-link="loopback"]');
    const unsafeHttpLink = body.locator('[data-link="unsafe-http"]');
    const unsafeFileLink = body.locator('[data-link="unsafe-file"]');

    await expect(safeLink).toBeVisible({ timeout: 30_000 });

    await test.step("clicking and pressing Enter on safe panel links opens them in the browser", async () => {
      await clickInBody(safeLink);
      await expect.poll(opened).toEqual([LINK_PANEL_URLS.panelSafe]);

      await pressKey(loopbackLink, "Enter");
      await expect.poll(opened).toEqual([LINK_PANEL_URLS.panelSafe, LINK_PANEL_URLS.panelLoopback]);
    });

    await test.step("unsafe panel link schemes never reach shell.openExternal", async () => {
      await clickInBody(unsafeHttpLink);
      await clickInBody(unsafeFileLink);
      await frameGesturesDecided(page);
      expect(await opened()).toEqual([LINK_PANEL_URLS.panelSafe, LINK_PANEL_URLS.panelLoopback]);
    });

    await test.step("a script-triggered link click while focus is elsewhere opens nothing", async () => {
      await focusOn(promptInput(page));
      await expect(promptInput(page)).toBeFocused();
      await safeLink.evaluate((anchor) => (anchor as HTMLAnchorElement).click());
      await frameGesturesDecided(page);
      expect(await opened()).toEqual([LINK_PANEL_URLS.panelSafe, LINK_PANEL_URLS.panelLoopback]);
    });

    await test.step("a link triggered inside a collapsed panel opens nothing", async () => {
      await panel.getByRole("button", { name: "Collapse Bookmarks" }).click();
      await expect(safeLink).toBeHidden();
      await safeLink.evaluate((anchor) => (anchor as HTMLAnchorElement).click());
      await frameGesturesDecided(page);
      expect(await opened()).toEqual([LINK_PANEL_URLS.panelSafe, LINK_PANEL_URLS.panelLoopback]);
    });

    await test.step("a safe link in a personal panel card opens while an unsafe link stays blocked", async () => {
      await panelHeaderButton(page, LINK_PANEL_ID, "open").click();
      await expect(shownPanelCard(page, LINK_PANEL_ID, "detail")).toBeVisible();
      const cardBody = shownPanelCardBody(page, LINK_PANEL_ID, "detail");
      const cardSafe = cardBody.locator('[data-card-link="safe"]');
      const cardUnsafe = cardBody.locator('[data-card-link="unsafe-file"]');
      await expect(cardSafe).toBeVisible({ timeout: 15_000 });

      await clickInBody(cardSafe);
      await expect
        .poll(opened)
        .toEqual([
          LINK_PANEL_URLS.panelSafe,
          LINK_PANEL_URLS.panelLoopback,
          LINK_PANEL_URLS.cardSafe,
        ]);

      await clickInBody(cardUnsafe);
      await frameGesturesDecided(page);
      expect(await opened()).toEqual([
        LINK_PANEL_URLS.panelSafe,
        LINK_PANEL_URLS.panelLoopback,
        LINK_PANEL_URLS.cardSafe,
      ]);
    });
  } finally {
    await launched.close();
  }
});

test("clicking a personal panel link in a remote-view window opens it on the viewing computer, not the home computer", async () => {
  test.setTimeout(240_000);
  const homeDir = scratchDir("infinitary-e2e-panel-links-home-");
  seedLinkPanel(homeDir);
  const provider = await startMockProvider();
  const home = await launchApp({
    userDataDir: homeDir,
    reuseMockProvider: provider,
    env: { INFINITARY_DEVICE_NAME: "Home PC" },
  });
  let viewer: LaunchedApp | undefined;
  try {
    await expect(home.page.locator(`[data-side-panel="${LINK_PANEL_ID}"]`)).toBeVisible({
      timeout: 60_000,
    });
    const homeOpened = await installOpenExternalRecorder(home.app);
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );

    viewer = await launchApp({ env: { INFINITARY_DEVICE_NAME: "Viewer Laptop" } });
    const viewerOpened = await installOpenExternalRecorder(viewer.app);
    const { page } = viewer;
    await expect(page.locator('[data-first-run-gate="open"]')).toBeVisible();
    await chooseWhereFirstMateLives(page, "running");
    await page.locator("[data-join-chip]").click();
    await page.getByLabel(`The link from your other ${COMPUTER.one}`).fill(invite.link);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Control it from here" }).click();
    await expect(page.locator("[data-remote-control]").first()).toHaveAttribute(
      "data-remote-control",
      "in-reach",
      { timeout: 60_000 },
    );

    const safeLink = panelBody(page, LINK_PANEL_ID).locator('[data-link="safe"]');
    await expect(safeLink).toBeVisible({ timeout: 60_000 });
    await clickInBody(safeLink);

    await expect.poll(viewerOpened).toEqual([LINK_PANEL_URLS.panelSafe]);
    await frameGesturesDecided(page);
    expect(await homeOpened()).toEqual([]);
  } finally {
    await viewer?.close();
    await home.close();
    await provider.close();
  }
});
