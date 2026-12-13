import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { WEBKIT_HIGHLIGHT_DELAY_MS } from "@shared/plugins/framePressScript";
import { expect, test } from "vitest";
import { commands, page } from "vitest/browser";

/**
 * GitHub issue #883: a panel opens a link only for the person's own press on
 * it, so the bridge's `link` message says whether the click was theirs - the
 * browser's own click, or the one the bridge makes for a finger held on the
 * link - and whether anything before the bridge's handler cancelled it, as a
 * React panel's handlers do from its root. A script's click and a cancelled
 * press reach the window as not pressed. Through the real bridge script in a
 * sandboxed frame, with the browser's own mouse and touch input.
 */

const FRAME = "panel-link-press";
const GUIDE = "https://example.com/guide";

const BODY = `<div id="root">
  <p><a id="guide" href="${GUIDE}">Guide</a></p>
  <p><a id="preview" href="${GUIDE}">Preview here</a></p>
</div>`;

const SCRIPT = `document.getElementById("root").addEventListener("click", function (event) {
  if (event.target.closest("#preview")) event.preventDefault();
});`;

/** Past WebKit's press moment, so the bridge clicks for the finger itself. */
const HELD = WEBKIT_HIGHLIGHT_DELAY_MS + 180;

/** The content policy's hash of an inline script, as the host allows a card's own script. */
async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

async function mounted(): Promise<{ frame: HTMLIFrameElement; pressed: unknown[] }> {
  const pressed: unknown[] = [];
  let ready = false;
  const frame = document.createElement("iframe");
  frame.name = FRAME;
  frame.title = "Links";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:360px;height:240px;border:0";
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as {
      type: string;
      href?: string;
      pressed?: unknown;
      document?: string;
    };
    if (data.type === "link" && data.href === GUIDE) pressed.push(data.pressed);
    if (data.type !== "ready") return;
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "initialize", document: data.document },
      "*",
    );
    ready = true;
  });
  frame.srcdoc = buildFrameDocument({
    csp: frameCsp([await scriptHash(SCRIPT)]),
    theme: "dark",
    style: "",
    html: BODY,
    script: SCRIPT,
  });
  document.body.replaceChildren(frame);
  await expect.poll(() => ready).toBe(true);
  return { frame, pressed };
}

test("a link's click is the person's press only from their own uncancelled mouse or finger", async () => {
  const { frame, pressed } = await mounted();
  const inFrame = page.frameLocator(page.elementLocator(frame));
  const guide = inFrame.getByRole("link", { name: "Guide" });

  await guide.click();
  await commands.evaluateInFrame(FRAME, '() => document.getElementById("guide").click()');
  await inFrame.getByRole("link", { name: "Preview here" }).click();
  await commands.holdTouchInFrame(FRAME, "#guide", HELD);
  await commands.holdTouchInFrame(FRAME, "#preview", HELD);
  // Heard after both held presses' own browser clicks, so a press heard twice shows here.
  await guide.click();

  await expect.poll(() => pressed.length).toBe(6);
  expect(pressed).toEqual([true, false, false, true, false, true]);
  expect(await commands.evaluateInFrame(FRAME, "() => location.href")).toBe("about:srcdoc");
});
