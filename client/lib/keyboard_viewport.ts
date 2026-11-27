import { type EditorView, tooltips } from "@codemirror/view";
import { isMobileDevice, noteSoftKeyboardVisible } from "./mobile.ts";

/**
 * Tracks the part of the layout that is actually visible above an on-screen
 * keyboard, and pins `#sb-root` to it via `--sb-viewport-top` and
 * `--sb-viewport-height`.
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
  // `clientHeight` is the stable layout height across iOS versions. Do not
  // subtract `vv.offsetTop` from `inset`: panning the visual viewport doesn't
  // shrink the keyboard, and subtracting it flickers the keyboard bar.
  const height = Math.max(0, Math.round(vv.height));
  const inset = Math.max(0, Math.round(input.layoutHeight - vv.height));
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

/**
 * Returns whether a vertical single-finger `touchmove` should be prevented
 * while the soft keyboard is open so iOS WebKit cannot pan `visualViewport`.
 */
export function shouldBlockTouchMove(
  scroller: {
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
  } | null,
  dx: number,
  dy: number,
): boolean {
  if (Math.abs(dx) > Math.abs(dy)) return false;
  if (!scroller) return true;
  const maxScroll = scroller.scrollHeight - scroller.clientHeight;
  if (maxScroll <= 1) return true;
  return (
    (dy > 0 && scroller.scrollTop <= 0) ||
    (dy < 0 && scroller.scrollTop >= maxScroll - 1)
  );
}

function findScrollableAncestor(
  target: EventTarget | null,
): HTMLElement | null {
  let el = target instanceof Element ? target : null;
  while (el && el !== document.documentElement && el !== document.body) {
    const overflowY = getComputedStyle(el).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") {
      return el as HTMLElement;
    }
    el = el.parentElement;
  }
  return null;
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

  let lastTop: number | undefined;
  let lastHeight: number | undefined;
  let touchActive = false;
  let resettingScroll = false;
  let pendingFrame = 0;
  let settleFrame = 0;
  let offsetTimer: ReturnType<typeof setTimeout> | undefined;
  let focusOutTimer: ReturnType<typeof setTimeout> | undefined;

  const resetScroll = () => {
    if (resettingScroll || touchActive) return;
    const vv = globalThis.visualViewport;
    const hasOffset =
      !!vv && Math.abs(vv.scale - 1) <= 0.01 && vv.offsetTop > 0;
    if (globalThis.scrollY === 0 && !hasOffset) return;
    resettingScroll = true;
    try {
      globalThis.scrollTo(0, 0);
    } finally {
      resettingScroll = false;
    }
  };

  const apply = (allowNonZeroTop: boolean) => {
    const { top, height, inset } = measure();
    const root = document.documentElement.style;
    const nextTop = top === 0 || allowNonZeroTop ? top : (lastTop ?? 0);
    if (!touchActive && nextTop !== lastTop) {
      lastTop = nextTop;
      root.setProperty("--sb-viewport-top", `${nextTop}px`);
    }
    if (height !== lastHeight) {
      lastHeight = height;
      root.setProperty("--sb-viewport-height", `${height}px`);
    }
    const hardwareKeyboard =
      inset > SOFT_KEYBOARD_INSET ? false : state.hardwareKeyboard;
    setState({ keyboardInset: inset, visibleHeight: height, hardwareKeyboard });

    clearTimeout(offsetTimer);
    if (top > 0 && !allowNonZeroTop) {
      offsetTimer = setTimeout(() => {
        resetScroll();
        requestAnimationFrame(() => apply(true));
      }, 350);
    }
  };

  const sync = () => {
    resetScroll();
    apply(false);
  };

  const schedule = (withSettleFrame: boolean) => {
    resetScroll();
    if (pendingFrame) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = 0;
      sync();
      if (withSettleFrame && !settleFrame) {
        settleFrame = requestAnimationFrame(() => {
          settleFrame = 0;
          sync();
        });
      }
    });
  };

  const onResize = () => schedule(true);
  const onScroll = () => schedule(false);
  const onFocusOut = () => {
    clearTimeout(focusOutTimer);
    focusOutTimer = setTimeout(() => schedule(true), 100);
  };

  let touchX = 0;
  let touchY = 0;
  let touchScroller: HTMLElement | null = null;

  const onTouchStart = (ev: TouchEvent) => {
    if (ev.touches.length !== 1) {
      touchActive = false;
      touchScroller = null;
      return;
    }
    touchActive = true;
    touchX = ev.touches[0].clientX;
    touchY = ev.touches[0].clientY;
    touchScroller = findScrollableAncestor(ev.target);
  };

  const onTouchMove = (ev: TouchEvent) => {
    if (!touchActive || ev.touches.length !== 1) return;
    const dx = ev.touches[0].clientX - touchX;
    const dy = ev.touches[0].clientY - touchY;
    touchX = ev.touches[0].clientX;
    touchY = ev.touches[0].clientY;
    if (state.keyboardInset < KEYBOARD_PRESENT_INSET) return;
    const vv = globalThis.visualViewport;
    if (vv && Math.abs(vv.scale - 1) > 0.01) return;
    if (ev.cancelable && shouldBlockTouchMove(touchScroller, dx, dy)) {
      ev.preventDefault();
    }
  };

  const onTouchEnd = () => {
    if (!touchActive) return;
    touchActive = false;
    touchScroller = null;
    if (state.keyboardInset >= KEYBOARD_PRESENT_INSET) schedule(false);
  };

  globalThis.visualViewport?.addEventListener("resize", onResize);
  globalThis.visualViewport?.addEventListener("scroll", onScroll);
  globalThis.addEventListener("resize", onResize);
  globalThis.addEventListener("scroll", onScroll);
  vk?.addEventListener("geometrychange", onResize);
  document.addEventListener("focusout", onFocusOut);
  document.addEventListener("touchstart", onTouchStart, { passive: true });
  document.addEventListener("touchmove", onTouchMove, { passive: false });
  document.addEventListener("touchend", onTouchEnd, { passive: true });
  document.addEventListener("touchcancel", onTouchEnd, { passive: true });
  document.addEventListener("keydown", onKeyDown, true);

  document.documentElement.classList.add("sb-viewport-tracked");
  sync();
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
