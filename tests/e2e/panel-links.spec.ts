import { expect, type Page, test } from "@playwright/test";
import { COMPUTER } from "../../src/shared/deviceNames";
import { scratchDir } from "../helpers/scratchDirs";
import { chooseWhereFirstMateLives } from "./firstLaunch";
import { panelBody } from "./frames";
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

function captureLinkLogs(page: Page): string[] {
  const logs: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("[infinitary] link ")) logs.push(text);
  });
  return logs;
}

test("personal panel and panel card links open on click and Enter while unsafe, unfocused and collapsed links stay blocked", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-links-");
  seedLinkPanel(userDataDir);
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1600, height: 900 });
    const opened = await installOpenExternalRecorder(app);
    const linkLogs = captureLinkLogs(page);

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
      await expect
        .poll(() => linkLogs)
        .toContain(`[infinitary] link ${LINK_PANEL_URLS.panelSafe}: opening it in the browser`);

      await pressKey(loopbackLink, "Enter");
      await expect.poll(opened).toEqual([LINK_PANEL_URLS.panelSafe, LINK_PANEL_URLS.panelLoopback]);
      await expect
        .poll(() => linkLogs)
        .toContain(`[infinitary] link ${LINK_PANEL_URLS.panelLoopback}: opening it in the browser`);
    });

    await test.step("unsafe panel link schemes never reach shell.openExternal", async () => {
      await clickInBody(unsafeHttpLink);
      await expect
        .poll(() => linkLogs)
        .toContain(
          `[infinitary] link ${LINK_PANEL_URLS.panelUnsafeHttp}: not opened, it is not an address a card may open`,
        );

      await clickInBody(unsafeFileLink);
      await expect
        .poll(() => linkLogs)
        .toContain(
          `[infinitary] link ${LINK_PANEL_URLS.panelUnsafeFile}: not opened, it is not an address a card may open`,
        );

      expect(await opened()).toEqual([LINK_PANEL_URLS.panelSafe, LINK_PANEL_URLS.panelLoopback]);
    });

    await test.step("a script-triggered link click while focus is elsewhere opens nothing", async () => {
      await focusOn(promptInput(page));
      await expect(promptInput(page)).toBeFocused();
      await safeLink.evaluate((anchor) => (anchor as HTMLAnchorElement).click());
      await expect
        .poll(() =>
          linkLogs.some((line) =>
            line.startsWith(
              `[infinitary] link ${LINK_PANEL_URLS.panelSafe}: not opened, its frame did not hold the window's focus`,
            ),
          ),
        )
        .toBe(true);
      expect(await opened()).toEqual([LINK_PANEL_URLS.panelSafe, LINK_PANEL_URLS.panelLoopback]);
    });

    await test.step("a link triggered inside a collapsed panel is refused by admission before focus", async () => {
      await panel.getByRole("button", { name: "Collapse Bookmarks" }).click();
      await expect(safeLink).toBeHidden();
      await safeLink.evaluate((anchor) => (anchor as HTMLAnchorElement).click());
      await expect
        .poll(() => linkLogs)
        .toContain(
          `[infinitary] link ${LINK_PANEL_URLS.panelSafe}: not opened, its card is not the one on screen`,
        );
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
      await expect
        .poll(() => linkLogs)
        .toContain(`[infinitary] link ${LINK_PANEL_URLS.cardSafe}: opening it in the browser`);

      await clickInBody(cardUnsafe);
      await expect
        .poll(() => linkLogs)
        .toContain(
          `[infinitary] link ${LINK_PANEL_URLS.cardUnsafeFile}: not opened, it is not an address a card may open`,
        );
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
    const homeLinkLogs = captureLinkLogs(home.page);
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );

    viewer = await launchApp({ env: { INFINITARY_DEVICE_NAME: "Viewer Laptop" } });
    const viewerOpened = await installOpenExternalRecorder(viewer.app);
    const viewerLinkLogs = captureLinkLogs(viewer.page);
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
    await expect
      .poll(() => viewerLinkLogs)
      .toContain(`[infinitary] link ${LINK_PANEL_URLS.panelSafe}: opening it in the browser`);
    expect(await homeOpened()).toEqual([]);
    expect(homeLinkLogs).toEqual([]);
  } finally {
    await viewer?.close();
    await home.close();
    await provider.close();
  }
});
