import type { PersonalExtensionView } from "@shared/personal/manifest";
import { buildFrameDocument, frameMountUrl, panelMountUrl } from "@shared/plugins/frameDocument";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { pluginHost } from "../../src/renderer/src/plugins/host";
import { createPanelSource } from "../../src/renderer/src/plugins/panelSource";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Third-party installed panels (`source: "installed"`) and attributed template
 * panels omit `onLink` across FramedPanelBody, FramedCard and TemplatePanelBody
 * to preserve their consent promise to send nothing off the user's computer
 * beyond consented integrations (`cardConsentPanelNote`, docs/ui-plugins.md).
 */

const PANEL_URL = "https://example.com/installed-panel";
const CARD_URL = "https://example.com/installed-card";
const TEMPLATE_URL = "https://example.com/installed-template";
const PANEL_MOUNT_ID = "acme-panel-1";
const CARD_MOUNT_ID = "acme-card-1";
const TEMPLATE_MOUNT_ID = "acme-template-1";
const TEMPLATE_PANEL_ID = "acme-template-probe";

const INSTALLED_PANEL: PersonalExtensionView = {
  id: "acme-links",
  source: "installed",
  by: "Acme",
  title: "Acme links",
  placement: { x: "left", y: "top" },
  order: 0,
  size: "content",
  present: true,
  ownPresence: false,
  moves: false,
  running: false,
  reads: [],
  sql: [],
  panel: null,
  frame: { version: "0123456789abcdef" },
  server: null,
  cardViews: ["detail"],
  cards: {
    detail: {
      view: "detail",
      title: "Acme detail",
      width: "regular",
    },
  },
  header: [{ id: "open", icon: "open", label: "Open Acme detail", emits: "detail" }],
  commands: [],
  error: null,
};

let disposeTemplate: (() => void) | null = null;

afterEach(() => {
  disposeTemplate?.();
  disposeTemplate = null;
  vi.restoreAllMocks();
});

function linkDocument(
  title: string,
  style: string,
  theme: "dark" | "light",
  href: string,
  label: string,
) {
  return buildFrameDocument({
    csp: "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
    theme,
    title,
    style,
    html: `<p><a href="${href}">${label}</a></p>`,
  });
}

test("installed panel, installed panel card and attributed template panel omit onLink and open nothing", async () => {
  const linkLogs: string[] = [];
  const activeWhenHeard = new Map<string, Element | null>();
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    const line = String(args[0] ?? "");
    if (!line.startsWith("[infinitary] link ")) return;
    linkLogs.push(line);
    const heard = /^\[infinitary\] link (.+): heard from its frame$/.exec(line);
    if (heard?.[1]) activeWhenHeard.set(heard[1], document.activeElement);
  });

  const home = subscribed(freshHome());
  const defaultMount = home["inf:frames:mount"];
  if (typeof defaultMount !== "function") throw new Error("the fresh home answers every mount");
  const bridge = fakeBridge({
    ...home,
    "inf:plugins:personal:list": { extensions: [INSTALLED_PANEL] },
  });
  bridge.answer("inf:app:open-external", { ok: true });
  bridge.answer("inf:frames:focused", null);

  let panelHtml: string | null = null;
  let cardHtml: string | null = null;
  let templateHtml: string | null = null;

  bridge.answer("inf:frames:mount", (request) => {
    if (
      request.kind === "panel" &&
      request.panel.source === "installed" &&
      request.panel.id === INSTALLED_PANEL.id
    ) {
      if (request.panel.view === "detail") {
        cardHtml = linkDocument(
          request.title,
          request.style,
          request.theme,
          CARD_URL,
          "Installed card link",
        );
        return { mountId: CARD_MOUNT_ID, url: panelMountUrl(CARD_MOUNT_ID) };
      }
      panelHtml = linkDocument(
        request.title,
        request.style,
        request.theme,
        PANEL_URL,
        "Installed panel link",
      );
      return { mountId: PANEL_MOUNT_ID, url: panelMountUrl(PANEL_MOUNT_ID) };
    }
    if (!("kind" in request) && request.template.html.includes("data-acme-template")) {
      templateHtml = linkDocument(
        request.title,
        request.style,
        request.theme,
        TEMPLATE_URL,
        "Attributed template link",
      );
      return { mountId: TEMPLATE_MOUNT_ID, url: frameMountUrl(TEMPLATE_MOUNT_ID) };
    }
    return defaultMount(request);
  });

  await openSize();
  await openWindow(bridge);

  const { source } = createPanelSource<string>("ready");
  disposeTemplate = pluginHost.sidePanels.register({
    id: TEMPLATE_PANEL_ID,
    pluginId: "acme-third-party",
    attribution: "Acme",
    title: "Acme template",
    preferredPlacement: { x: "left", y: "top" },
    order: 1,
    size: "content",
    newestLast: false,
    source,
    frame: {
      html: `<div data-acme-template=""><p><a href="${TEMPLATE_URL}">Attributed template link</a></p></div>`,
    },
  });

  // Vitest runs in Chromium without Electron's app-frame:// handler, so feed the
  // bridge documents into each mount's real sandboxed iframe via srcdoc.
  await expect
    .poll(() =>
      document.querySelector<HTMLIFrameElement>(`iframe[data-frame-mount="${PANEL_MOUNT_ID}"]`),
    )
    .toBeTruthy();
  const panelIframe = document.querySelector<HTMLIFrameElement>(
    `iframe[data-frame-mount="${PANEL_MOUNT_ID}"]`,
  );
  if (!panelIframe || !panelHtml) throw new Error("Installed panel frame never mounted");
  panelIframe.srcdoc = panelHtml;
  await expect.poll(() => panelIframe.hasAttribute("data-frame-drawn")).toBe(true);

  await page
    .frameLocator(page.getByTitle("Acme links"))
    .getByRole("link", { name: "Installed panel link" })
    .click();
  await expect.poll(() => activeWhenHeard.has(PANEL_URL)).toBe(true);
  expect(activeWhenHeard.get(PANEL_URL)).toBe(panelIframe);

  await expect
    .poll(() =>
      document.querySelector<HTMLIFrameElement>(`iframe[data-frame-mount="${TEMPLATE_MOUNT_ID}"]`),
    )
    .toBeTruthy();
  const templateIframe = document.querySelector<HTMLIFrameElement>(
    `iframe[data-frame-mount="${TEMPLATE_MOUNT_ID}"]`,
  );
  if (!templateIframe || !templateHtml) throw new Error("Attributed template frame never mounted");
  templateIframe.srcdoc = templateHtml;
  await expect.poll(() => templateIframe.hasAttribute("data-frame-drawn")).toBe(true);

  await page
    .frameLocator(page.getByTitle("Acme template"))
    .getByRole("link", { name: "Attributed template link" })
    .click();
  await expect.poll(() => activeWhenHeard.has(TEMPLATE_URL)).toBe(true);
  expect(activeWhenHeard.get(TEMPLATE_URL)).toBe(templateIframe);

  const openDetail = document.querySelector<HTMLButtonElement>(
    `[data-side-panel="${INSTALLED_PANEL.id}"] [data-panel-header-button="open"]`,
  );
  if (!openDetail) throw new Error("Installed panel header button missing");
  await userEvent.click(openDetail);

  await expect
    .poll(() =>
      document.querySelector<HTMLIFrameElement>(`iframe[data-frame-mount="${CARD_MOUNT_ID}"]`),
    )
    .toBeTruthy();
  const cardIframe = document.querySelector<HTMLIFrameElement>(
    `iframe[data-frame-mount="${CARD_MOUNT_ID}"]`,
  );
  if (!cardIframe || !cardHtml) throw new Error("Installed panel card frame never mounted");
  cardIframe.srcdoc = cardHtml;
  await expect.poll(() => cardIframe.hasAttribute("data-frame-drawn")).toBe(true);

  await page
    .frameLocator(page.getByTitle("Acme detail"))
    .getByRole("link", { name: "Installed card link" })
    .click();
  await expect.poll(() => activeWhenHeard.has(CARD_URL)).toBe(true);
  expect(activeWhenHeard.get(CARD_URL)).toBe(cardIframe);

  // Each sending iframe held focus when its message arrived, so an erroneously wired
  // openPanelFrameLink would resolve focus on the immediate microtask queue.
  await Promise.resolve();
  await Promise.resolve();
  expect(linkLogs).toEqual([
    `[infinitary] link ${PANEL_URL}: heard from its frame`,
    `[infinitary] link ${TEMPLATE_URL}: heard from its frame`,
    `[infinitary] link ${CARD_URL}: heard from its frame`,
  ]);
  expect(bridge.requests("inf:app:open-external")).toEqual([]);
});
