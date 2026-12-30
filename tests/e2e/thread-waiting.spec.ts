import { expect, type Page, test } from "@playwright/test";
import { PI_CONTROL_PROFILE } from "../../src/core/pi/controlProfile";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import type { DeviceGrant } from "../../src/shared/devices";
import * as m from "../../src/shared/i18n/messages.generated";
import { type ConnectionClient, connectClient } from "../helpers/connectionClient";
import { scratchDir } from "../helpers/scratchDirs";
import { launchClaudeCrew, signedInAs } from "./claudeCrew";
import { clusterFixture } from "./clusterFixture";
import {
  CLAUDE_CREW_PROMPT_MARKER,
  CLAUDE_HELD_CARD_MARKER,
  CLAUDE_HELD_REPLY,
  CLAUDE_REFUSED_PROMPT_MARKER,
  MOCK_CLAUDE_HELD_ANSWER,
  MOCK_CLAUDE_HELD_CARD_TITLE,
} from "./crewScripts";
import type { LaunchedApp } from "./launch";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { type MockProviderServer, SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { heroShot, regionShot } from "./pictures";
import { cardReply, cardThread, showCard } from "./stack";

/**
 * The thread's waiting line (FI3-592; docs/card-threads.md, "The waiting
 * line"). The captain replies under a Claude crewmate's card, and the
 * reply meets Claude refusing the sign-in: the app keeps it on the lane,
 * attempts nothing more, and the thread says so - saved, what holds it and
 * who goes next - instead of going quiet. The line is read from the task's
 * state, so a restart on the same login shows it again; once another login
 * serves, the kept reply goes out, the crewmate answers in the thread, and
 * the line is gone.
 *
 * The login changes between launches, because that is where the app reads
 * it for sure (tests/e2e/claude-crew-cutoff.spec.ts).
 */

const TITLE = `chart the reef ${CLAUDE_CREW_PROMPT_MARKER} ${CLAUDE_REFUSED_PROMPT_MARKER} ${CLAUDE_HELD_CARD_MARKER}`;

function thread(page: Page) {
  return page.locator("[data-card-thread]");
}

/** The waiting line a held account writes, by its typed wait and class. */
function heldLine(page: Page) {
  return thread(page).locator('[data-thread-waiting="account"][data-thread-hold="refused"]');
}

test("a reply kept behind a refused sign-in says so in its thread, across a restart, until the crewmate answers", async () => {
  // Three launches of one app: each keeps the minute it would have as a
  // test of its own.
  test.setTimeout(3 * 60_000);
  const homeDir = scratchDir("infinitary-home-");
  const mockProvider: MockProviderServer = await startMockProvider();
  const taskPrompt = (page: Page) => page.getByRole("textbox", { name: "Task prompt" });
  let launched: LaunchedApp | undefined;
  try {
    mockProvider.refuseClaude(false);
    launched = await launchClaudeCrew({
      homeDir,
      reuseMockProvider: mockProvider,
      prepareHome: signedInAs("account-one"),
    });
    const userDataDir = launched.userDataDir;
    const input = taskPrompt(launched.page);
    await expect(input).toBeEnabled({ timeout: 30_000 });
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${TITLE}`);
    await input.press("Enter");
    await expect
      .poll(
        () =>
          launched?.page.evaluate(
            async (title) =>
              (await window.infinitary.cards.list()).some((c) => c.title === title && !c.awaiting),
            MOCK_CLAUDE_HELD_CARD_TITLE,
          ),
        { timeout: 45_000 },
      )
      .toBe(true);
    await showCard(launched.page, MOCK_CLAUDE_HELD_CARD_TITLE);

    mockProvider.refuseClaude(true);
    const reply = cardReply(launched.page).field;
    await reply.click();
    await reply.fill(CLAUDE_HELD_REPLY);
    await cardReply(launched.page).send.click();
    await expect(heldLine(launched.page)).toBeVisible({ timeout: 45_000 });
    await expect(thread(launched.page).locator("[data-thread-working]")).toHaveCount(0);
    await thread(launched.page).screenshot({
      path: test.info().outputPath("thread-waiting-held.png"),
    });
    await launched.close();
    launched = undefined;

    launched = await launchClaudeCrew({
      userDataDir,
      homeDir,
      reuseMockProvider: mockProvider,
      prepareHome: signedInAs("account-one"),
    });
    await expect(taskPrompt(launched.page)).toBeEnabled({ timeout: 30_000 });
    await showCard(launched.page, MOCK_CLAUDE_HELD_CARD_TITLE);
    await expect(heldLine(launched.page)).toBeVisible({ timeout: 30_000 });
    await thread(launched.page).screenshot({
      path: test.info().outputPath("thread-waiting-restart.png"),
    });
    await launched.close();
    launched = undefined;

    mockProvider.refuseClaude(false);
    launched = await launchClaudeCrew({
      userDataDir,
      homeDir,
      reuseMockProvider: mockProvider,
      prepareHome: signedInAs("account-two"),
    });
    await expect(taskPrompt(launched.page)).toBeEnabled({ timeout: 30_000 });
    await showCard(launched.page, MOCK_CLAUDE_HELD_CARD_TITLE);
    await expect(
      thread(launched.page)
        .locator('[data-thread-message="crewmate"]')
        .filter({ hasText: MOCK_CLAUDE_HELD_ANSWER }),
    ).toBeVisible({ timeout: 45_000 });
    await expect(thread(launched.page).locator("[data-thread-waiting]")).toHaveCount(0);
    await thread(launched.page).screenshot({
      path: test.info().outputPath("thread-waiting-answered.png"),
    });
  } finally {
    await launched?.close();
    await mockProvider.close();
  }
});

const awayTitle = "Survey notes";
const homeTitle = "Survey briefing";
const reply = "Please include the north pier.";
const held = m.cardThreadWaitComputer({ computer: "Studio Mac 1" });
const computerWait = '[data-thread-waiting="computer"]';

async function replyUnder(page: Page, cardId: string, words: string) {
  const composer = cardReply(page);
  await composer.field.fill(words);
  await composer.send.click();
  const thread = cardThread(page, cardId);
  await expect(
    thread.locator('[data-thread-message="captain"]').filter({ hasText: words }),
  ).toBeVisible();
  return thread;
}

/** A crewmate's card from a paired work computer, which is not connected, and a first mate's card. */
async function surveyApp() {
  const peers: DeviceGrant[] = [];
  const userDataDir = clusterFixture([0, 1], peers);
  const peer = peers[0];
  if (!peer) throw new Error("The fixture paired no work computer");
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    cards.upsert({
      id: "survey-notes",
      author: "crewmate",
      taskId: "sample-1-0",
      title: awayTitle,
      meta: "crew",
      body: "<p>The first draft of the survey is ready.</p>",
      status: "ready",
      priority: 50,
      createdAt: Date.now(),
      actions: [{ id: "done", label: "Done", default: true }],
    });
    cards.upsert({
      id: "survey-briefing",
      author: "firstmate",
      title: homeTitle,
      meta: "first mate",
      body: "<p>The survey is on the work list.</p>",
      status: "ready",
      priority: 50,
      createdAt: Date.now(),
      actions: [{ id: "done", label: "Done", default: true }],
    });
  } finally {
    db.close();
  }
  const app = await launchApp({ userDataDir, withMockProvider: true });
  return { app, page: app.page, grant: { ...peer, at: `127.0.0.1:${app.connectionPort}` } };
}

/** The work computer's reach as the crewmate's row tells it. */
function reach(page: Page) {
  return expect.poll(() =>
    page.evaluate(async () => {
      const { tasks } = await window.infinitary.tasks.board();
      return tasks.find((task) => task.id === "sample-1-0")?.place?.reach;
    }),
  );
}

/** Connects the work computer as its crew's host, which takes each order of words as `take` says. */
function connectWork(grant: DeviceGrant, take: () => unknown) {
  return connectClient(grant, {
    as: "work",
    appVersion: "0.1.0",
    changes: ["placed-project-address", "app-tool-commands", "app-command-tool"],
    answer: (channel) => {
      if (channel === "inf:session:roster") return { tasksDir: "/placed-crew", tasks: [] };
      if (channel === "inf:session:open")
        return {
          state: {
            sessionId: "placed-survey",
            backend: "pi",
            controlProfile: PI_CONTROL_PROFILE,
            streaming: false,
          },
        };
      if (channel === "inf:session:prompt") return take();
      throw new Error(`The work computer was asked ${channel}`);
    },
  });
}

/** The id of each order that handed the work computer these words: it does an order it already has only once. */
function orders(connection: ConnectionClient, words: string) {
  return connection.asked
    .filter(({ channel }) => channel === "inf:session:prompt")
    .map(({ args }) => (args as [{ orderId: string; text: string }])[0])
    .filter(({ text }) => text.includes(words))
    .map(({ orderId }) => orderId);
}

test("a reply to a crewmate on an out-of-reach computer says what it is waiting for", async () => {
  const { app, page, grant } = await surveyApp();
  try {
    await resizeWindow(app.app, page, { width: 1440, height: 900 });
    await showCard(page, awayTitle);
    const connection = await connectClient(grant);
    try {
      await expect
        .poll(() =>
          page.evaluate(async (id) => {
            return (await window.infinitary.devices.list()).find((device) => device.id === id)
              ?.inReach;
          }, grant.deviceId),
        )
        .toBe(true);
    } finally {
      await connection.close();
    }
    await reach(page).toBe("out-of-reach");
    const thread = await replyUnder(page, "survey-notes", reply);
    await expect(thread.locator(computerWait)).toHaveText(held);
    await expect(thread.locator("[data-thread-working]")).toHaveCount(0);
    await regionShot(thread, test.info().outputPath("held-thread.png"));
    await heroShot(app.app, page, {
      region: thread,
      name: "card-reply-computer-wait",
      dir: test.info().outputPath("hero"),
    });
    await thread.getByRole("button", { name: "Collapse thread" }).click();
    const cue = page.locator('[data-thread-cue="survey-notes"]');
    await expect(cue).toContainText(held);
    await regionShot(cue, test.info().outputPath("held-thread-folded.png"));

    await showCard(page, homeTitle);
    const local = await replyUnder(page, "survey-briefing", "Please keep the survey on the list.");
    await expect(local.locator(computerWait)).toHaveCount(0);

    const returning = await connectClient(grant);
    try {
      await reach(page).toBe("in-reach");
      await showCard(page, awayTitle);
      await expect(cue).toBeVisible();
      await expect(cue).not.toContainText(held);
      const online = await replyUnder(page, "survey-notes", "Also mark the harbor light.");
      await expect(online.locator(computerWait)).toHaveCount(0);
    } finally {
      await returning.close();
    }
  } finally {
    await app.close();
  }
});

test("a reply handed to a computer that has just gone says it waits once the app notices", async () => {
  const { app, page, grant } = await surveyApp();
  try {
    await resizeWindow(app.app, page, { width: 1440, height: 900 });
    await showCard(page, awayTitle);
    // Asleep with its connection still open: the order arrives nowhere the app can hear of.
    const asleep = await connectWork(grant, () => new Promise(() => {}));
    try {
      await reach(page).toBe("in-reach");
      const thread = await replyUnder(page, "survey-notes", reply);
      await expect.poll(() => orders(asleep, reply)).toEqual([expect.stringMatching(/./)]);
      await expect(thread.locator("[data-thread-working]")).toBeVisible();
      await expect(thread.locator(computerWait)).toHaveCount(0);
    } finally {
      await asleep.close();
    }
    await reach(page).toBe("out-of-reach");
    const thread = cardThread(page, "survey-notes");
    await expect(thread.locator(computerWait)).toHaveText(held);
    await expect(thread.locator("[data-thread-working]")).toHaveCount(0);
    await regionShot(thread, test.info().outputPath("early-thread.png"));

    const awake = await connectWork(grant, () => ({ turn: 1 }));
    try {
      await reach(page).toBe("in-reach");
      await expect(thread.locator(computerWait)).toHaveCount(0);
      await expect.poll(() => orders(awake, reply)).toEqual(orders(asleep, reply));
    } finally {
      await awake.close();
    }
  } finally {
    await app.close();
  }
});
