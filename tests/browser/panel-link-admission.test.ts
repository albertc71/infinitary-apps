import { afterEach, expect, test } from "vitest";
import { panelCardEntryId } from "../../src/renderer/src/app/stack";
import {
  panelCardFrameAdmitted,
  panelFrameAdmitted,
} from "../../src/renderer/src/plugins/frames/panelLink";

/**
 * GitHub issue #883 and docs/ui-plugins.md ("A frame's links"): a panel's
 * link opens only from a frame a person can see - a panel on screen, or the
 * panel card the stack shows - never from one kept mounted while out of sight.
 */

afterEach(() => {
  document.body.replaceChildren();
});

/** A panel's frame inside its section inside a part of the window, each marked as given. */
function panelFrame(around: string[], panel: string[] = []): HTMLIFrameElement {
  const part = document.createElement("div");
  for (const name of around) part.setAttribute(name, name === "aria-hidden" ? "true" : "");
  const section = document.createElement("section");
  section.setAttribute("data-side-panel", "bookmarks");
  for (const name of panel) section.setAttribute(name, "");
  const frame = document.createElement("iframe");
  section.append(frame);
  part.append(section);
  document.body.append(part);
  return frame;
}

test.each([
  { where: "a panel on screen", around: [], panel: [], admitted: true },
  { where: "a panel on a rail on screen", around: ["data-rail"], panel: [], admitted: true },
  { where: "a draft's panel", around: ["data-panel-draft"], panel: [], admitted: false },
  { where: "an inert part of the window", around: ["inert"], panel: [], admitted: false },
  { where: "a part hidden from reading", around: ["aria-hidden"], panel: [], admitted: false },
  { where: "a hidden panel", around: [], panel: ["hidden"], admitted: false },
  { where: "a collapsed panel", around: [], panel: ["data-side-panel-collapsed"], admitted: false },
  {
    where: "a panel off its rail",
    around: [],
    panel: ["data-side-panel-off-rail"],
    admitted: false,
  },
  { where: "a folded panel", around: [], panel: ["data-side-panel-folded"], admitted: false },
])("a link from $where opens: $admitted", ({ around, panel, admitted }) => {
  expect(panelFrameAdmitted(panelFrame(around, panel), false, () => false)).toBe(admitted);
});

test("a link from a draft, a folded rail or a frame no longer in the window does not open", () => {
  expect(panelFrameAdmitted(panelFrame([]), true, () => false)).toBe(false);
  expect(panelFrameAdmitted(panelFrame(["data-rail"]), false, () => true)).toBe(false);
  expect(panelFrameAdmitted(document.createElement("iframe"), false, () => false)).toBe(false);
  expect(panelFrameAdmitted(null, false, () => false)).toBe(false);
});

test("a panel card's link opens only while the stack shows that card", () => {
  const shown = () => panelCardEntryId("bookmarks", "detail");
  const card = (marks: string[]) => {
    const host = document.createElement("div");
    for (const name of marks) host.setAttribute(name, name === "aria-hidden" ? "true" : "");
    const frame = document.createElement("iframe");
    host.append(frame);
    document.body.append(host);
    return frame;
  };
  expect(panelCardFrameAdmitted("bookmarks", "detail", card([]), shown)).toBe(true);
  expect(panelCardFrameAdmitted("bookmarks", "other", card([]), shown)).toBe(false);
  for (const mark of ["inert", "hidden", "aria-hidden"]) {
    expect(panelCardFrameAdmitted("bookmarks", "detail", card([mark]), shown)).toBe(false);
  }
  expect(panelCardFrameAdmitted("bookmarks", "detail", null, shown)).toBe(false);
});
