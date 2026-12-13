import { afterEach, describe, expect, it, vi } from "vitest";
import { openPanelFrameLink } from "./panelLink";

/**
 * GitHub issue #883 and docs/ui-plugins.md ("A frame's links"): a personal or
 * built-in panel, or its panel card, opens a link in the browser only for the
 * person's own uncancelled press on it, at an address a card may open, from
 * the sending frame still mounted and shown, while that frame holds the
 * window's focus.
 */

function stubFrame(
  mountId: string,
  name = "frame-a",
): {
  element: HTMLIFrameElement;
  setMountId: (next: string) => void;
} {
  let currentMount = mountId;
  const element = {
    name,
    getAttribute: (attr: string) => (attr === "data-frame-mount" ? currentMount : null),
  } as unknown as HTMLIFrameElement;
  return {
    element,
    setMountId: (next: string) => {
      currentMount = next;
    },
  };
}

function infoLines(): string[] {
  return (console.info as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((call) =>
    String(call[0]),
  );
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

afterEach(() => {
  vi.restoreAllMocks();
});

const GUIDE = "https://example.com/docs/guide?tab=1#top";
const OPENING = "opening it in the browser";
const NOT_A_CARD_ADDRESS = "not opened, it is not an address a card may open";

type LinkCase = {
  case: string;
  href: string;
  pressed?: boolean;
  admitted?: boolean;
  focused?: boolean;
  line: string;
};

describe("openPanelFrameLink", () => {
  it.each<LinkCase>([
    { case: "a pressed https address", href: GUIDE, line: OPENING },
    {
      case: "a pressed address on this computer",
      href: "http://localhost:3000/preview",
      line: OPENING,
    },
    {
      case: "a script's click or a cancelled press",
      href: GUIDE,
      pressed: false,
      line: "not opened, no uncancelled press on this panel link",
    },
    {
      case: "plain http to another computer",
      href: "http://192.168.1.20:8080/",
      line: NOT_A_CARD_ADDRESS,
    },
    { case: "a script address", href: "javascript:alert(1)", line: NOT_A_CARD_ADDRESS },
    {
      case: "a panel that is not shown",
      href: GUIDE,
      admitted: false,
      line: "not opened, its card is not the one on screen",
    },
    {
      case: "a frame without the window's focus",
      href: GUIDE,
      focused: false,
      line: 'not opened, its frame did not hold the window\'s focus (focus was on textarea "Message")',
    },
  ])("$case: $line", async ({ href, pressed = true, admitted = true, focused = true, line }) => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const frame = stubFrame("mount-1");
    const open = vi.fn(async () => ({ ok: true as const }));

    openPanelFrameLink(href, {
      pressed,
      frame: () => frame.element,
      admitted: () => admitted,
      holdsFocus: async () => focused,
      focusedOn: () => 'textarea "Message"',
      open,
    });
    await flushMicrotasks();

    expect(open.mock.calls).toEqual(line === OPENING ? [[href]] : []);
    expect(infoLines()).toEqual([`[infinitary] link ${href}: ${line}`]);
  });

  it("rejects a pending link when the iframe is replaced or remounted during deferred focus resolution", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});

    const oldFrame = stubFrame("mount-old", "name-old");
    const newFrame = stubFrame("mount-new", "name-new");
    let activeFrame: HTMLIFrameElement | null = oldFrame.element;
    let resolveFocus!: (value: boolean) => void;
    let focusTargetAfterSwap: HTMLIFrameElement | null = oldFrame.element;
    const open = vi.fn(async () => ({ ok: true as const }));

    openPanelFrameLink("https://example.com/swapped-iframe", {
      pressed: true,
      frame: () => activeFrame,
      admitted: () => true,
      holdsFocus: (readFrame) =>
        new Promise<boolean>((resolve) => {
          resolveFocus = (value) => {
            focusTargetAfterSwap = readFrame();
            resolve(value);
          };
        }),
      focusedOn: () => 'iframe "Bookmarks"',
      open,
    });

    activeFrame = newFrame.element;
    resolveFocus(true);
    await flushMicrotasks();

    expect(focusTargetAfterSwap).toBeNull();
    expect(open).not.toHaveBeenCalled();

    const reused = stubFrame("mount-1", "name-1");
    let resolveSecond!: (value: boolean) => void;
    openPanelFrameLink("https://example.com/changed-mount", {
      pressed: true,
      frame: () => reused.element,
      admitted: () => true,
      holdsFocus: () =>
        new Promise<boolean>((resolve) => {
          resolveSecond = resolve;
        }),
      focusedOn: () => 'iframe "Bookmarks"',
      open,
    });

    reused.setMountId("mount-2");
    resolveSecond(true);
    await flushMicrotasks();

    expect(open).not.toHaveBeenCalled();
    expect(infoLines()).toEqual([
      "[infinitary] link https://example.com/swapped-iframe: not opened, its panel is not shown on screen",
      "[infinitary] link https://example.com/changed-mount: not opened, its panel is not shown on screen",
    ]);
  });

  it("logs why a link is dropped when a panel leaves screen while focus is being checked", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const frame = stubFrame("mount-1");
    let shown = true;
    let resolveFocus!: (value: boolean) => void;
    const open = vi.fn(async () => ({ ok: true as const }));

    openPanelFrameLink("https://example.com/mid-check", {
      pressed: true,
      frame: () => frame.element,
      admitted: () => shown,
      holdsFocus: () =>
        new Promise<boolean>((resolve) => {
          resolveFocus = resolve;
        }),
      focusedOn: () => "nothing",
      open,
    });

    shown = false;
    resolveFocus(true);
    await flushMicrotasks();

    expect(open).not.toHaveBeenCalled();
    expect(infoLines()).toEqual([
      "[infinitary] link https://example.com/mid-check: not opened, its panel is not shown on screen",
    ]);
  });

  it("logs focus denial and opens nothing when the focus check rejects", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const frame = stubFrame("mount-1");
    const open = vi.fn(async () => ({ ok: true as const }));

    openPanelFrameLink("https://example.com/rejected-focus", {
      pressed: true,
      frame: () => frame.element,
      admitted: () => true,
      holdsFocus: () => Promise.reject(new Error("window closing")),
      focusedOn: () => 'textarea "Message"',
      open,
    });
    await flushMicrotasks();

    expect(open).not.toHaveBeenCalled();
    expect(infoLines()).toEqual([
      '[infinitary] link https://example.com/rejected-focus: not opened, its frame did not hold the window\'s focus (focus was on textarea "Message")',
    ]);
  });
});
