import { afterEach, describe, expect, it, vi } from "vitest";
import { openPanelFrameLink } from "./panelLink";

/**
 * GitHub issue #883 and docs/ui-plugins.md ("A frame's links"):
 *
 * Formal rule (bounded exhaustive check):
 * A link message from a panel or panel card frame requests an external open
 * (`open` / `inf:app:open-external`) if and only if the address passes the safe
 * external URL allowlist (`https:` or loopback/`.localhost` `http:`), the
 * sending iframe exists and keeps the same element and mount identity before
 * and after focus resolves, the sender stays admitted before and after focus
 * resolves, and the frame holds the window's focus.
 */

const ADDRESS_CASES: readonly { href: string; safe: boolean }[] = [
  { href: "https://example.com/docs/guide?tab=1#top", safe: true },
  { href: "http://localhost:3000/preview", safe: true },
  { href: "http://127.0.0.1:8080/health", safe: true },
  { href: "http://[::1]:5173/", safe: true },
  { href: "http://app.localhost:4173/panel", safe: true },
  { href: "http://example.com/insecure", safe: false },
  { href: "http://notlocalhost:3000/", safe: false },
  { href: "http://192.168.1.20:8080/", safe: false },
  { href: "javascript:alert(1)", safe: false },
  { href: "file:///etc/hosts", safe: false },
  { href: "data:text/html,<script>alert(1)</script>", safe: false },
  { href: "not-a-valid-url", safe: false },
];

type MountState = "same" | "null-sender" | "replaced-iframe" | "changed-mount-id";
type FocusOutcome = "focused" | "unfocused" | "rejected" | "sync-throw";
type OpenOutcome = "ok" | "refused" | "error";

const MOUNT_STATES: readonly MountState[] = [
  "same",
  "null-sender",
  "replaced-iframe",
  "changed-mount-id",
];
const FOCUS_OUTCOMES: readonly FocusOutcome[] = ["focused", "unfocused", "rejected", "sync-throw"];
const OPEN_OUTCOMES: readonly OpenOutcome[] = ["ok", "refused", "error"];
const BOOLS: readonly boolean[] = [true, false];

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

describe("openPanelFrameLink bounded exhaustive rule check", () => {
  it("requests an external open iff the URL is safe, the sending mount is unchanged, the panel stays admitted before and after focus resolves, and focus holds", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    let checked = 0;

    for (const { href, safe } of ADDRESS_CASES) {
      for (const mountState of MOUNT_STATES) {
        for (const admittedBefore of BOOLS) {
          for (const admittedAfter of BOOLS) {
            for (const focus of FOCUS_OUTCOMES) {
              for (const openOutcome of OPEN_OUTCOMES) {
                checked += 1;
                const first = stubFrame("mount-1", "frame-1");
                const replacement = stubFrame("mount-2", "frame-2");
                let currentFrame: HTMLIFrameElement | null =
                  mountState === "null-sender" ? null : first.element;
                let admittedCalls = 0;
                const admitted = () => {
                  admittedCalls += 1;
                  return admittedCalls === 1 ? admittedBefore : admittedAfter;
                };
                const open = vi.fn(() => {
                  if (openOutcome === "ok") return Promise.resolve({ ok: true as const });
                  if (openOutcome === "refused")
                    return Promise.resolve({ ok: false as const, refused: true as const });
                  return Promise.reject(new Error("no browser"));
                });
                const holdsFocus = (readFrame: () => HTMLIFrameElement | null) => {
                  if (focus === "sync-throw") throw new Error("focus query threw");
                  if (focus === "rejected") return Promise.reject(new Error("ipc closed"));
                  if (mountState === "replaced-iframe") currentFrame = replacement.element;
                  if (mountState === "changed-mount-id") first.setMountId("mount-2");
                  return Promise.resolve(focus === "focused" && readFrame() !== null);
                };

                openPanelFrameLink(href, {
                  frame: () => currentFrame,
                  admitted,
                  holdsFocus,
                  focusedOn: () => 'textarea "Message"',
                  open,
                });
                await flushMicrotasks();

                const shouldRequestOpen =
                  safe &&
                  mountState === "same" &&
                  admittedBefore &&
                  admittedAfter &&
                  focus === "focused";
                if (shouldRequestOpen) {
                  expect(
                    open,
                    `expected open request for ${href} (mount=${mountState}, admitted=${admittedBefore}->${admittedAfter}, focus=${focus}, open=${openOutcome})`,
                  ).toHaveBeenCalledTimes(1);
                  expect(open).toHaveBeenCalledWith(href);
                } else {
                  expect(
                    open,
                    `expected block for ${href} (mount=${mountState}, admitted=${admittedBefore}->${admittedAfter}, focus=${focus}, open=${openOutcome})`,
                  ).not.toHaveBeenCalled();
                }
              }
            }
          }
        }
      }
    }

    expect(checked).toBe(
      ADDRESS_CASES.length *
        MOUNT_STATES.length *
        BOOLS.length *
        BOOLS.length *
        FOCUS_OUTCOMES.length *
        OPEN_OUTCOMES.length,
    );
  });

  it("rejects a pending link when the iframe is replaced or remounted during deferred focus resolution", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});

    // Case 1: FrameMount replaces the iframe element before focus resolves.
    const oldFrame = stubFrame("mount-old", "name-old");
    const newFrame = stubFrame("mount-new", "name-new");
    let activeFrame: HTMLIFrameElement | null = oldFrame.element;
    let resolveFocus!: (value: boolean) => void;
    let focusTargetAfterSwap: HTMLIFrameElement | null = oldFrame.element;
    const open = vi.fn(async () => ({ ok: true as const }));

    openPanelFrameLink("https://example.com/swapped-iframe", {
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

    // Case 2: same iframe element mutates data-frame-mount before focus resolves.
    const reused = stubFrame("mount-1", "name-1");
    let resolveSecond!: (value: boolean) => void;
    openPanelFrameLink("https://example.com/changed-mount", {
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
