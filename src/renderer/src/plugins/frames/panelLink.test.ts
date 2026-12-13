import { afterEach, describe, expect, it, vi } from "vitest";
import { openPanelFrameLink } from "./panelLink";

/**
 * GitHub issue #883 and docs/ui-plugins.md ("A frame's links"):
 *
 * Formal rule (bounded exhaustive check):
 * A link message from a panel or panel card frame opens in the external browser
 * if and only if the address passes the safe external URL allowlist (`https:` or
 * loopback/`.localhost` `http:`), the frame is admitted on screen both when heard
 * and after focus resolves, and the frame holds the window's focus.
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

type FocusOutcome = "focused" | "unfocused" | "rejected" | "sync-throw";
type OpenOutcome = "ok" | "refused" | "error";

const FOCUS_OUTCOMES: readonly FocusOutcome[] = ["focused", "unfocused", "rejected", "sync-throw"];
const OPEN_OUTCOMES: readonly OpenOutcome[] = ["ok", "refused", "error"];
const BOOLS: readonly boolean[] = [true, false];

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
  it("opens externally iff the URL is safe, the panel stays admitted before and after focus resolves, and the frame holds focus", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    let checked = 0;

    for (const { href, safe } of ADDRESS_CASES) {
      for (const admittedBefore of BOOLS) {
        for (const admittedAfter of BOOLS) {
          for (const focus of FOCUS_OUTCOMES) {
            for (const openOutcome of OPEN_OUTCOMES) {
              checked += 1;
              let calls = 0;
              const admitted = () => {
                calls += 1;
                return calls === 1 ? admittedBefore : admittedAfter;
              };
              const open = vi.fn(() => {
                if (openOutcome === "ok") return Promise.resolve({ ok: true as const });
                if (openOutcome === "refused")
                  return Promise.resolve({ ok: false as const, refused: true as const });
                return Promise.reject(new Error("no browser"));
              });
              const holdsFocus = () => {
                if (focus === "sync-throw") throw new Error("focus query threw");
                if (focus === "rejected") return Promise.reject(new Error("ipc closed"));
                return Promise.resolve(focus === "focused");
              };

              openPanelFrameLink(href, {
                frame: () => null,
                admitted,
                holdsFocus,
                focusedOn: () => 'textarea "Message"',
                open,
              });
              await flushMicrotasks();

              const shouldOpen = safe && admittedBefore && admittedAfter && focus === "focused";
              if (shouldOpen) {
                expect(
                  open,
                  `expected open for ${href} (admitted=${admittedBefore}->${admittedAfter}, focus=${focus}, open=${openOutcome})`,
                ).toHaveBeenCalledTimes(1);
                expect(open).toHaveBeenCalledWith(href);
              } else {
                expect(
                  open,
                  `expected block for ${href} (admitted=${admittedBefore}->${admittedAfter}, focus=${focus}, open=${openOutcome})`,
                ).not.toHaveBeenCalled();
              }
            }
          }
        }
      }
    }

    expect(checked).toBe(
      ADDRESS_CASES.length *
        BOOLS.length *
        BOOLS.length *
        FOCUS_OUTCOMES.length *
        OPEN_OUTCOMES.length,
    );
  });

  it("logs why a link is dropped when a panel leaves screen while focus is being checked", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    let shown = true;
    let resolveFocus!: (value: boolean) => void;
    const open = vi.fn(async () => ({ ok: true as const }));

    openPanelFrameLink("https://example.com/mid-check", {
      frame: () => null,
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
    const open = vi.fn(async () => ({ ok: true as const }));

    openPanelFrameLink("https://example.com/rejected-focus", {
      frame: () => null,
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
