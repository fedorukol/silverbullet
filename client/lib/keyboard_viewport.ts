import { type EditorView, tooltips } from "@codemirror/view";
import { isMobileDevice, noteSoftKeyboardVisible } from "./mobile.ts";

/**
 * Tracks the part of the layout that is actually visible above an on-screen
 * keyboard, and pins `#sb-root` to it via `--sb-viewport-top` and
 * `--sb-viewport-height`.
 *
 * Chromium reports the keyboard through the VirtualKeyboard API once
 * `overlaysContent` is set; `interactive-widget=resizes-content` alone
 * shrinks the page but gives no way to tell a collapsed keyboard from an
 * open one. WebKit only shrinks the visual viewport, and on iOS 26 also
 * scrolls the document (despite `overflow: hidden`) to reveal the caret,
 * which pushes the top bar off-screen; that scroll is undone here.
 */
export type KeyboardViewportState = {
  /** Height of the layout hidden behind the keyboard, in CSS pixels. */
  keyboardInset: number;
  /** Height of the visible area `#sb-root` is pinned to. */
  visibleHeight: number;
  /**
   * A physical keypress was seen while no on-screen keyboard was up. Cleared
   * again as soon as an on-screen keyboard appears.
   */
  hardwareKeyboard: boolean;
};

/** Below this inset there is no keyboard, only rounding or a thin accessory row. */
export const KEYBOARD_PRESENT_INSET = 40;
const SOFT_KEYBOARD_INSET = 150;

type VirtualKeyboard = EventTarget & {
  overlaysContent: boolean;
  boundingRect: DOMRect;
};

let state: KeyboardViewportState = {
  keyboardInset: 0,
  visibleHeight: 0,
  hardwareKeyboard: false,
};
const listeners = new Set<(state: KeyboardViewportState) => void>();
let installed = false;

export function keyboardViewportState(): KeyboardViewportState {
  return state;
}

export function subscribeKeyboardViewport(
  listener: (state: KeyboardViewportState) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function virtualKeyboard(): VirtualKeyboard | undefined {
  return (navigator as { virtualKeyboard?: VirtualKeyboard }).virtualKeyboard;
}

export type ViewportInput = {
  innerHeight: number;
  layoutHeight: number;
  visualViewport?: { height: number; offsetTop: number; scale: number };
  /** Set when the VirtualKeyboard API overlays the keyboard on the page. */
  virtualKeyboardHeight?: number;
};

export function measureViewport(input: ViewportInput): {
  top: number;
  height: number;
  inset: number;
} {
  if (input.virtualKeyboardHeight !== undefined) {
    const inset = Math.max(0, Math.round(input.virtualKeyboardHeight));
    return {
      top: 0,
      height: Math.max(0, Math.round(input.innerHeight - inset)),
      inset,
    };
  }
  const vv = input.visualViewport;
  // Pinch zoom also shrinks the visual viewport; that is not a keyboard.
  if (!vv || Math.abs(vv.scale - 1) > 0.01) {
    return { top: 0, height: Math.round(input.layoutHeight), inset: 0 };
  }
  // `innerHeight` shrinks with the keyboard on iOS 26 but not on iOS 27;
  // `clientHeight` is the stable layout height on both.
  // Do not subtract `vv.offsetTop`: panning the visual viewport shifts where
  // the visible window sits inside the layout viewport, not how tall the
  // keyboard is. Subtracting it made `inset` drop below KEYBOARD_PRESENT_INSET
  // whenever iOS scrolled the visual viewport down, flickering the keyboard
  // bar and yanking editor scroll back to the cursor.
  const height = Math.max(0, Math.round(vv.height));
  const inset = Math.max(0, Math.round(input.layoutHeight - vv.height));
  // Clamp `offsetTop` to the valid pan range so iOS rubber-band overscroll
  // (negative or past the bottom) never shoves `#sb-root` off-screen.
  const top = Math.min(inset, Math.max(0, Math.round(vv.offsetTop)));
  return { top, height, inset };
}

function measure() {
  const vk = virtualKeyboard();
  return measureViewport({
    innerHeight: globalThis.innerHeight,
    layoutHeight: document.documentElement.clientHeight,
    visualViewport: globalThis.visualViewport ?? undefined,
    virtualKeyboardHeight: vk?.overlaysContent
      ? vk.boundingRect.height
      : undefined,
  });
}

let lastAppliedTop: number | undefined;
let lastAppliedHeight: number | undefined;

function applyViewport(): boolean {
  if (globalThis.scrollY !== 0) {
    globalThis.scrollTo(0, 0);
    // WebKit updates `visualViewport.offsetTop` asynchronously after
    // `scrollTo(0, 0)`. Applying the stale pre-reset offset now would jump
    // `#sb-root` down for one frame and back up on the next; wait for the
    // follow-up frame instead.
    return true;
  }
  const { top, height, inset } = measure();
  const root = document.documentElement.style;
  if (top !== lastAppliedTop) {
    lastAppliedTop = top;
    root.setProperty("--sb-viewport-top", `${top}px`);
  }
  if (height !== lastAppliedHeight) {
    lastAppliedHeight = height;
    root.setProperty("--sb-viewport-height", `${height}px`);
  }

  const hardwareKeyboard =
    inset > SOFT_KEYBOARD_INSET ? false : state.hardwareKeyboard;
  setState({ keyboardInset: inset, visibleHeight: height, hardwareKeyboard });
  return false;
}

function setState(next: KeyboardViewportState) {
  if (
    next.keyboardInset === state.keyboardInset &&
    next.visibleHeight === state.visibleHeight &&
    next.hardwareKeyboard === state.hardwareKeyboard
  ) {
    return;
  }
  state = next;
  noteSoftKeyboardVisible(next.keyboardInset > SOFT_KEYBOARD_INSET);
  for (const listener of listeners) listener(state);
}

function onKeyDown(ev: KeyboardEvent) {
  // On-screen keyboards on Android report "Unidentified"/"Process" (keyCode
  // 229); iOS reports real keys, but only while its keyboard is visible.
  if (ev.isComposing || ev.key === "Unidentified" || ev.key === "Process") {
    return;
  }
  if (state.hardwareKeyboard || measure().inset >= KEYBOARD_PRESENT_INSET) {
    return;
  }
  setState({ ...state, hardwareKeyboard: true });
}

export function installKeyboardViewport() {
  if (installed || !isMobileDevice()) return;
  installed = true;

  const vk = virtualKeyboard();
  if (vk) vk.overlaysContent = true;

  let pendingFrame = 0;
  let settleFrame = 0;
  let focusOutTimer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (withSettleFrame: boolean) => {
    if (pendingFrame) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = 0;
      const deferred = applyViewport();
      // WebKit settles the final visual viewport a frame after resize or a
      // document scroll reset; coalesce to a single follow-up frame.
      if ((deferred || withSettleFrame) && !settleFrame) {
        settleFrame = requestAnimationFrame(() => {
          settleFrame = 0;
          applyViewport();
        });
      }
    });
  };
  const onResize = () => schedule(true);
  const onScroll = () => schedule(false);
  // iOS WebKit can leave a non-zero visualViewport.offsetTop after the
  // keyboard dismisses without firing a final scroll/resize event.
  const onFocusOut = () => {
    clearTimeout(focusOutTimer);
    focusOutTimer = setTimeout(() => schedule(true), 100);
  };

  globalThis.visualViewport?.addEventListener("resize", onResize);
  globalThis.visualViewport?.addEventListener("scroll", onScroll);
  globalThis.addEventListener("resize", onResize);
  globalThis.addEventListener("scroll", onScroll);
  vk?.addEventListener("geometrychange", onResize);
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("keydown", onKeyDown, true);

  document.documentElement.classList.add("sb-viewport-tracked");
  if (applyViewport()) {
    schedule(false);
  }
}

/**
 * CodeMirror sizes tooltips (e.g. the completion list) against the whole
 * window, which on iOS still extends behind the on-screen keyboard. Once the
 * viewport is tracked, the editor's own scroll area is the visible space.
 */
export const keyboardAwareTooltips = tooltips({
  tooltipSpace: (view: EditorView) => {
    const window = {
      top: 0,
      left: 0,
      right: globalThis.innerWidth,
      bottom: globalThis.innerHeight,
    };
    if (!installed) return window;
    return {
      ...window,
      bottom: Math.min(
        window.bottom,
        view.scrollDOM.getBoundingClientRect().bottom,
      ),
    };
  },
});
