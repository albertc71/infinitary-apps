import { railsFolded } from "../../app/shellLayout";
import { panelCardEntryId, shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";
import { frameHoldsFocus } from "./frameFocus";
import { describeFocus, noteFrameLink, openFrameLink } from "./frameLink";

const HIDDEN_PANEL_ANCESTOR =
  '[data-panel-draft], [inert], [hidden], [aria-hidden="true"], [data-side-panel-collapsed], [data-side-panel-off-rail], [data-side-panel-folded]';

const HIDDEN_CARD_ANCESTOR = '[inert], [hidden], [aria-hidden="true"]';

// Panels that are drafts, collapsed, off-rail, folded or on folded docked rails stay
// mounted in the DOM while out of sight and must not admit link clicks.
export function panelFrameAdmitted(
  frame: HTMLIFrameElement | null,
  draft = false,
  isRailsFolded: () => boolean = railsFolded,
): boolean {
  if (draft || !frame?.isConnected) return false;
  if (frame.closest(HIDDEN_PANEL_ANCESTOR) !== null) return false;
  if (isRailsFolded() && frame.closest("[data-rail]") !== null) return false;
  return true;
}

export function panelCardFrameAdmitted(
  panelId: string,
  cardId: string,
  frame: HTMLIFrameElement | null,
  shownId: () => string | undefined = () => shownEntry(useShellStore.getState())?.id,
): boolean {
  if (!frame?.isConnected) return false;
  if (frame.closest(HIDDEN_CARD_ANCESTOR) !== null) return false;
  return shownId() === panelCardEntryId(panelId, cardId);
}

export type PanelFrameLinkSteps = {
  pressed: boolean;
  frame: () => HTMLIFrameElement | null;
  admitted: (sender: HTMLIFrameElement | null) => boolean;
  holdsFocus?: (frame: () => HTMLIFrameElement | null) => Promise<boolean>;
  focusedOn?: () => string;
  open?: (href: string) => Promise<unknown>;
};

function mountIdentityOf(frame: HTMLIFrameElement | null): string | null {
  if (!frame) return null;
  return `${frame.getAttribute("data-frame-mount") ?? ""}\0${frame.name ?? ""}`;
}

/**
 * Captures the sending iframe and its mount identity up front so a code or font
 * remount during async `frameHoldsFocus` resolution cannot let a replacement
 * frame's focus open the previous frame's pending address.
 */
export function openPanelFrameLink(href: string, steps: PanelFrameLinkSteps): void {
  const holdsFocus = steps.holdsFocus ?? frameHoldsFocus;
  const focusedOn = steps.focusedOn ?? (() => describeFocus(document.activeElement));
  const open = steps.open ?? ((address: string) => window.infinitary.app.openExternal(address));
  const sender = steps.frame();
  const senderMount = mountIdentityOf(sender);
  const sameMount = () =>
    sender !== null && steps.frame() === sender && mountIdentityOf(sender) === senderMount;
  const admittedNow = () => sameMount() && steps.admitted(sender);
  openFrameLink(href, {
    admitted: admittedNow,
    whenFocused: (then, otherwise) => {
      try {
        void holdsFocus(() => (sameMount() ? sender : null)).then(
          (focused) => {
            if (!focused) {
              otherwise();
              return;
            }
            if (!admittedNow()) {
              // i18n-exempt: not shown (a console line)
              noteFrameLink(href, "not opened, its panel is not shown on screen");
              return;
            }
            if (!steps.pressed) {
              // i18n-exempt: not shown (a console line)
              noteFrameLink(href, "not opened, no uncancelled press on this panel link");
              return;
            }
            then();
          },
          () => otherwise(),
        );
      } catch {
        otherwise();
      }
    },
    focusedOn,
    open,
  });
}
