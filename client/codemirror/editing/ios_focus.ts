import type { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { primeSoftKeyboard } from "../../lib/mobile.ts";

const isIOS =
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

const TAP_MOVE_LIMIT_PX = 10;
const TAP_MAX_MS = 400;
const HANDOFF_FALLBACK_MS = 180;
const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, summary, label, [role="button"], .sb-line-handle, .sb-wiki-link';

/**
 * Raises the iOS keyboard from the top-anchored primer input on a clean tap
 * while unfocused, then hands focus to `contentDOM` once the viewport resizes.
 * Leaves all touch/selection handling native once the editor is focused.
 */
const iosFocusPlugin = ViewPlugin.fromClass(
  class {
    tap: { x: number; y: number; time: number } | null = null;
    handoffTimer: ReturnType<typeof setTimeout> | undefined;
    handoffFrame = 0;
    cleanupResize: (() => void) | undefined;

    constructor(readonly view: EditorView) {
      const dom = view.scrollDOM;
      dom.addEventListener("touchstart", this.onTouchStart, { passive: true });
      dom.addEventListener("touchmove", this.onTouchMove, { passive: true });
      dom.addEventListener("touchend", this.onTouchEnd, { passive: false });
      dom.addEventListener("touchcancel", this.onTouchCancel, {
        passive: true,
      });
    }

    destroy() {
      const dom = this.view.scrollDOM;
      dom.removeEventListener("touchstart", this.onTouchStart);
      dom.removeEventListener("touchmove", this.onTouchMove);
      dom.removeEventListener("touchend", this.onTouchEnd);
      dom.removeEventListener("touchcancel", this.onTouchCancel);
      this.cancelHandoff();
    }

    cancelHandoff() {
      clearTimeout(this.handoffTimer);
      this.handoffTimer = undefined;
      cancelAnimationFrame(this.handoffFrame);
      this.handoffFrame = 0;
      this.cleanupResize?.();
      this.cleanupResize = undefined;
    }

    canIntercept(ev: TouchEvent): boolean {
      return (
        !this.view.hasFocus &&
        !this.view.state.readOnly &&
        this.view.contentDOM.isContentEditable &&
        ev.touches.length <= 1
      );
    }

    onTouchStart = (ev: TouchEvent) => {
      if (
        !this.canIntercept(ev) ||
        ev.touches.length !== 1 ||
        (ev.target instanceof Element &&
          ev.target.closest(INTERACTIVE_SELECTOR))
      ) {
        this.tap = null;
        return;
      }
      const { clientX: x, clientY: y } = ev.touches[0];
      this.tap = { x, y, time: Date.now() };
    };

    onTouchMove = (ev: TouchEvent) => {
      if (!this.tap || ev.touches.length !== 1) {
        this.tap = null;
        return;
      }
      const { clientX, clientY } = ev.touches[0];
      if (
        Math.hypot(clientX - this.tap.x, clientY - this.tap.y) >
        TAP_MOVE_LIMIT_PX
      ) {
        this.tap = null;
      }
    };

    onTouchCancel = () => {
      this.tap = null;
    };

    onTouchEnd = (ev: TouchEvent) => {
      const tap = this.tap;
      this.tap = null;
      if (
        !tap ||
        Date.now() - tap.time > TAP_MAX_MS ||
        !this.canIntercept(ev)
      ) {
        return;
      }
      if (ev.cancelable) ev.preventDefault();
      const pos =
        this.view.posAtCoords({ x: tap.x, y: tap.y }) ??
        this.view.state.doc.length;
      primeSoftKeyboard();
      this.scheduleHandoff(pos);
    };

    scheduleHandoff(pos: number) {
      this.cancelHandoff();
      const finish = () => {
        this.cancelHandoff();
        this.handoffFrame = requestAnimationFrame(() => {
          this.handoffFrame = 0;
          const view = this.view;
          const clamped = Math.min(pos, view.state.doc.length);
          view.dispatch({
            selection: { anchor: clamped },
            effects: EditorView.scrollIntoView(clamped, {
              y: "nearest",
              yMargin: 24,
            }),
          });
          view.contentDOM.focus({ preventScroll: true });
          if (
            globalThis.scrollY !== 0 ||
            (globalThis.visualViewport?.offsetTop ?? 0) > 0
          ) {
            globalThis.scrollTo(0, 0);
          }
        });
      };

      const vv = globalThis.visualViewport;
      if (vv) {
        vv.addEventListener("resize", finish, { once: true });
        this.cleanupResize = () => vv.removeEventListener("resize", finish);
      }
      this.handoffTimer = setTimeout(finish, HANDOFF_FALLBACK_MS);
    }
  },
);

export function iosFocusHandling(): Extension {
  return isIOS ? iosFocusPlugin : [];
}
