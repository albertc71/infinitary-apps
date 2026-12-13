import { buildFrameDocument, frameMountUrl } from "@shared/plugins/frameDocument";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { panelCardEntryId } from "../../src/renderer/src/app/stack";
import {
  panelCardFrameAdmitted,
  panelFrameAdmitted,
} from "../../src/renderer/src/plugins/frames/panelLink";
import { pluginHost } from "../../src/renderer/src/plugins/host";
import { createPanelSource } from "../../src/renderer/src/plugins/panelSource";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * GitHub issue #883: a Tier-2 template side panel (`TemplatePanelBody` in
 * `Rail.tsx`) opens safe `a[href]` links on click while blocking unsafe schemes
 * and unfocused script clicks.
 */

const SAFE_URL = "https://example.com/template-docs";
const UNSAFE_URL = "javascript:void(0)";
const PANEL_ID = "template-links-probe";
const MOUNT_ID = "template-links-1";

let disposePanel: (() => void) | null = null;

afterEach(() => {
  disposePanel?.();
  disposePanel = null;
  vi.restoreAllMocks();
});

test("a template panel opens focused safe links and blocks unsafe or unfocused clicks", async () => {
  const linkLogs: string[] = [];
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    const line = String(args[0] ?? "");
    if (line.startsWith("[infinitary] link ")) linkLogs.push(line);
  });

  const home = subscribed(freshHome());
  const defaultMount = home["inf:frames:mount"];
  if (typeof defaultMount !== "function") throw new Error("the fresh home answers every mount");
  const bridge = fakeBridge(home);
  bridge.answer("inf:app:open-external", { ok: true });
  bridge.answer("inf:frames:focused", null);
  let mountedHtml: string | null = null;
  bridge.answer("inf:frames:mount", (request) => {
    if (!("kind" in request) && request.template.html.includes("data-template-link")) {
      mountedHtml = buildFrameDocument({
        csp: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
        theme: request.theme,
        title: request.title,
        style: request.style,
        html: request.template.html,
        ...(request.template.script ? { script: request.template.script } : {}),
      });
      return { mountId: MOUNT_ID, url: frameMountUrl(MOUNT_ID) };
    }
    return defaultMount(request);
  });

  await openSize();
  await openWindow(bridge);

  const { source } = createPanelSource<string>("ready");
  disposePanel = pluginHost.sidePanels.register({
    id: PANEL_ID,
    pluginId: "builtin",
    attribution: null,
    title: "Template links",
    preferredPlacement: { x: "left", y: "top" },
    order: 0,
    size: "content",
    newestLast: false,
    source,
    frame: {
      html: `<div data-template-link=""><p><a data-safe="" href="${SAFE_URL}">Template docs</a></p><p><a data-unsafe="" href="${UNSAFE_URL}">Bad link</a></p></div>`,
      script:
        'window.addEventListener("message", (event) => { if (event.data === "synthetic-click") document.querySelector("[data-safe]")?.click(); });',
    },
  });

  // Vitest runs in Chromium without Electron's app-frame:// handler, so feed the
  // assembled frame document into FrameMount's real sandboxed iframe via srcdoc.
  await expect
    .poll(() => document.querySelector<HTMLIFrameElement>(`iframe[data-frame-mount="${MOUNT_ID}"]`))
    .toBeTruthy();
  const iframe = document.querySelector<HTMLIFrameElement>(
    `iframe[data-frame-mount="${MOUNT_ID}"]`,
  );
  if (!iframe || !mountedHtml) throw new Error("Template panel frame never mounted");
  iframe.srcdoc = mountedHtml;

  await expect.poll(() => iframe.hasAttribute("data-frame-drawn")).toBe(true);

  const frame = page.frameLocator(page.getByTitle("Template links"));
  const safe = frame.getByRole("link", { name: "Template docs" });
  const unsafe = frame.getByRole("link", { name: "Bad link" });

  await safe.click();
  await expect.poll(() => bridge.requests("inf:app:open-external")).toEqual([[SAFE_URL]]);
  await expect
    .poll(() => linkLogs)
    .toContain(`[infinitary] link ${SAFE_URL}: opening it in the browser`);

  await unsafe.click();
  await expect
    .poll(() => linkLogs)
    .toContain(`[infinitary] link ${UNSAFE_URL}: not opened, it is not an address a card may open`);
  expect(bridge.requests("inf:app:open-external")).toEqual([[SAFE_URL]]);

  const outside = document.querySelector<HTMLElement>("textarea, button");
  outside?.focus();
  expect(document.activeElement).not.toBe(iframe);
  iframe.contentWindow?.postMessage("synthetic-click", "*");
  await expect
    .poll(() =>
      linkLogs.some((line) =>
        line.startsWith(
          `[infinitary] link ${SAFE_URL}: not opened, its frame did not hold the window's focus`,
        ),
      ),
    )
    .toBe(true);
  expect(bridge.requests("inf:app:open-external")).toEqual([[SAFE_URL]]);
});

test("panelFrameAdmitted and panelCardFrameAdmitted hold across every bounded DOM visibility state", () => {
  const bools = [false, true] as const;
  let panelCases = 0;

  for (const connected of bools) {
    for (const draft of bools) {
      for (const inDraftWrapper of bools) {
        for (const inert of bools) {
          for (const hidden of bools) {
            for (const ariaHidden of bools) {
              for (const collapsed of bools) {
                for (const offRailOrFolded of ["none", "off-rail", "folded"] as const) {
                  for (const inRail of bools) {
                    for (const railsFolded of bools) {
                      panelCases += 1;
                      const root = document.createElement("div");
                      if (inRail) root.setAttribute("data-rail", "left");
                      if (inDraftWrapper) root.setAttribute("data-panel-draft", "probe");
                      if (inert) root.setAttribute("inert", "");
                      if (ariaHidden) root.setAttribute("aria-hidden", "true");

                      const section = document.createElement("section");
                      section.setAttribute("data-side-panel", "probe");
                      if (collapsed) section.setAttribute("data-side-panel-collapsed", "");
                      if (offRailOrFolded === "off-rail")
                        section.setAttribute("data-side-panel-off-rail", "");
                      if (offRailOrFolded === "folded")
                        section.setAttribute("data-side-panel-folded", "");
                      if (hidden) section.setAttribute("hidden", "");

                      const iframe = document.createElement("iframe");
                      section.appendChild(iframe);
                      root.appendChild(section);
                      if (connected) document.body.appendChild(root);

                      try {
                        const expected =
                          connected &&
                          !draft &&
                          !inDraftWrapper &&
                          !inert &&
                          !hidden &&
                          !ariaHidden &&
                          !collapsed &&
                          offRailOrFolded === "none" &&
                          !(inRail && railsFolded);
                        expect(panelFrameAdmitted(iframe, draft, () => railsFolded)).toBe(expected);
                      } finally {
                        root.remove();
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  expect(panelFrameAdmitted(null, false, () => false)).toBe(false);
  expect(panelCases).toBe(2 ** 9 * 3);

  let cardCases = 0;
  for (const connected of bools) {
    for (const inert of bools) {
      for (const hidden of bools) {
        for (const ariaHidden of bools) {
          for (const isShown of bools) {
            cardCases += 1;
            const host = document.createElement("div");
            if (inert) host.setAttribute("inert", "");
            if (hidden) host.setAttribute("hidden", "");
            if (ariaHidden) host.setAttribute("aria-hidden", "true");
            const iframe = document.createElement("iframe");
            host.appendChild(iframe);
            if (connected) document.body.appendChild(host);
            try {
              const shownId = isShown ? panelCardEntryId("bookmarks", "detail") : "card-other";
              const expected = connected && !inert && !hidden && !ariaHidden && isShown;
              expect(panelCardFrameAdmitted("bookmarks", "detail", iframe, () => shownId)).toBe(
                expected,
              );
            } finally {
              host.remove();
            }
          }
        }
      }
    }
  }
  expect(
    panelCardFrameAdmitted("bookmarks", "detail", null, () =>
      panelCardEntryId("bookmarks", "detail"),
    ),
  ).toBe(false);
  expect(cardCases).toBe(2 ** 5);
});
