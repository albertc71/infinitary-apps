import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import * as m from "../../src/shared/i18n/messages.generated";
import { SECRET_GIVE_WORDS } from "../../src/shared/secretGive";
import { SECRETS_WORDS, type SecretsView } from "../../src/shared/secrets";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// Intent: issue #4040. Replace closes its form once the value is saved, also
// when the status line names the connection that took it or a card answered
// meanwhile cleared the line, and the next Replace starts from the version just
// saved. A refused save keeps the form open and says why.
// Data: the controller's own answers for one secret a connection holds
// (settings.entrySaved.bounded.test.ts checks which answers it gives).
const REF = "notes-key";

test("Replace closes its form on every save the home wrote, and stays open on a refused one", async () => {
  await openSize();
  const home = freshHome();
  const at = (version: number, message: string | null = null): SecretsView => ({
    ...(home["inf:secrets:view"] as SecretsView),
    availability: "available",
    entries: [
      {
        ref: REF,
        label: "Notes key",
        version,
        revision: String(version).repeat(64),
        updatedAt: Date.UTC(2026, 11, 14, 12),
        environment: "",
        lastRequest: null,
      },
    ],
    message,
  });
  const bridge = fakeBridge({
    ...home,
    "inf:secrets:shown": { shown: true },
    "inf:secrets:view": at(1),
  });
  await openWindow(bridge);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await userEvent.click(button(m.shellTopBarSettings()));
  await userEvent.click(page.getByRole("tab", { name: m.panelSettingsSecrets(), exact: true }));
  await userEvent.click(page.getByText("Notes key", { exact: true }));
  const value = page.getByLabelText(SECRETS_WORDS.value, { exact: true });
  const replace = async (answer: SecretsView) => {
    bridge.answer("inf:secrets:entry", answer);
    await userEvent.click(button(SECRETS_WORDS.replace));
    await userEvent.fill(value, "invented-notes-key");
    await userEvent.click(button(SECRETS_WORDS.save));
  };

  const updated = SECRET_GIVE_WORDS.saved(["Notes"], [], SECRETS_WORDS.saved);
  await replace({ ...at(2, updated), saved: { ref: REF, version: 2 } });
  await expect.element(value).not.toBeInTheDocument();
  await expect.element(page.getByRole("status").getByText(updated)).toBeVisible();

  await replace({ ...at(3), saved: { ref: REF, version: 3 } });
  await expect.element(value).not.toBeInTheDocument();

  await replace(at(4, SECRETS_WORDS.stale));
  await expect.element(page.getByRole("alert")).toHaveTextContent(SECRETS_WORDS.stale);
  await expect.element(value).toBeVisible();
  expect(
    bridge.requests("inf:secrets:entry").map(([{ expectedVersion }]) => expectedVersion),
  ).toEqual([1, 2, 3]);
});
