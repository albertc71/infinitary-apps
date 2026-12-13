import { railsFolded } from "../../app/shellLayout";
import { panelCardEntryId, shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";
import { frameHoldsFocus } from "./frameFocus";
import { describeFocus, noteFrameLink, openFrameLink } from "./frameLink";

const HIDDEN_PANEL_ANCESTOR =
  '[data-panel-draft], [inert], [hidden], [aria-hidden="true"], [data-side-panel-collapsed], [data-side-panel-off-rail], [data-side-panel-folded]';

const HIDDEN_CARD_ANCESTOR = '[inert], [hidden], [aria-hidden="true"]';

/**
 * Whether a side panel's frame is visible and interactive on screen.
 * Draft previews, detached frames, hidden/inert/collapsed/off-rail/folded panels
 * and panels on folded docked rails never admit link clicks.
 */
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

/**
 * Whether a panel card's frame belongs to the stack entry currently shown on screen.
 */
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
  frame: () => HTMLIFrameElement | null;
  admitted: () => boolean;
  holdsFocus?: (frame: () => HTMLIFrameElement | null) => Promise<boolean>;
  focusedOn?: () => string;
  open?: (href: string) => Promise<unknown>;
};

/**
 * Opens a link message posted by a panel or panel card frame through the shared
 * card-link allowlist and host external-URL channel (`inf:app:open-external`).
 *
 * Uses `frameHoldsFocus` (which also checks Chromium's main-process focused
 * frame when focus moved directly between frames) and re-checks admission after
 * that async check resolves so a panel collapsed or card dismissed mid-check
 * cannot open a browser window.
 */
export function openPanelFrameLink(href: string, steps: PanelFrameLinkSteps): void {
  const holdsFocus = steps.holdsFocus ?? frameHoldsFocus;
  const focusedOn = steps.focusedOn ?? (() => describeFocus(document.activeElement));
  const open = steps.open ?? ((address: string) => window.infinitary.app.openExternal(address));
  openFrameLink(href, {
    admitted: steps.admitted,
    whenFocused: (then, otherwise) => {
      try {
        void holdsFocus(steps.frame).then(
          (focused) => {
            if (!focused) {
              otherwise();
              return;
            }
            if (!steps.admitted()) {
              // i18n-exempt: not shown (a console line)
              noteFrameLink(href, "not opened, its panel is not shown on screen");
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
