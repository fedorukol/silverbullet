import { expect, test } from "vitest";
import { measureViewport, shouldBlockTouchMove } from "./keyboard_viewport.ts";

test("iOS 27: only the visual viewport shrinks", () => {
  expect(
    measureViewport({
      innerHeight: 714,
      layoutHeight: 714,
      visualViewport: { height: 384, offsetTop: 0, scale: 1 },
    }),
  ).toEqual({ top: 0, height: 384, inset: 330 });
});

test("iOS 26: innerHeight shrinks too, so the inset comes from clientHeight", () => {
  expect(
    measureViewport({
      innerHeight: 544,
      layoutHeight: 714,
      visualViewport: { height: 377, offsetTop: 0, scale: 1 },
    }),
  ).toEqual({ top: 0, height: 377, inset: 337 });
});

test("a scrolled visual viewport keeps its offset and full keyboard inset", () => {
  expect(
    measureViewport({
      innerHeight: 1086,
      layoutHeight: 1124,
      visualViewport: { height: 784, offsetTop: 38, scale: 1 },
    }),
  ).toEqual({ top: 38, height: 784, inset: 340 });
});

test("scrolling the visual viewport to the bottom does not collapse the keyboard inset", () => {
  expect(
    measureViewport({
      innerHeight: 844,
      layoutHeight: 844,
      visualViewport: { height: 508, offsetTop: 336, scale: 1 },
    }),
  ).toEqual({ top: 336, height: 508, inset: 336 });
});

test("rubber-band overscroll offsets are clamped to the layout bounds", () => {
  expect(
    measureViewport({
      innerHeight: 844,
      layoutHeight: 844,
      visualViewport: { height: 508, offsetTop: -24, scale: 1 },
    }),
  ).toEqual({ top: 0, height: 508, inset: 336 });

  expect(
    measureViewport({
      innerHeight: 844,
      layoutHeight: 844,
      visualViewport: { height: 508, offsetTop: 380, scale: 1 },
    }),
  ).toEqual({ top: 336, height: 508, inset: 336 });
});

test("sub-pixel visual viewport measurements round to integer CSS pixels", () => {
  expect(
    measureViewport({
      innerHeight: 844,
      layoutHeight: 844,
      visualViewport: { height: 507.6, offsetTop: 12.4, scale: 1 },
    }),
  ).toEqual({ top: 12, height: 508, inset: 336 });
});

test("pinch zoom is not mistaken for a keyboard", () => {
  expect(
    measureViewport({
      innerHeight: 714,
      layoutHeight: 714,
      visualViewport: { height: 357, offsetTop: 120, scale: 2 },
    }),
  ).toEqual({ top: 0, height: 714, inset: 0 });
});

test("the VirtualKeyboard API wins over the visual viewport", () => {
  expect(
    measureViewport({
      innerHeight: 789,
      layoutHeight: 789,
      visualViewport: { height: 789, offsetTop: 0, scale: 1 },
      virtualKeyboardHeight: 311,
    }),
  ).toEqual({ top: 0, height: 478, inset: 311 });
});

test("a collapsed Android keyboard reports no inset while focus stays", () => {
  expect(
    measureViewport({
      innerHeight: 789,
      layoutHeight: 789,
      virtualKeyboardHeight: 0,
    }),
  ).toEqual({ top: 0, height: 789, inset: 0 });
});

test("touchmove guard blocks non-scrollable areas and scroll boundaries only", () => {
  // Non-scrollable chrome (e.g. top bar) blocks vertical pan, allows horizontal
  expect(shouldBlockTouchMove(null, 0, -10)).toBe(true);
  expect(shouldBlockTouchMove(null, 20, 5)).toBe(false);

  // Short page that doesn't overflow blocks vertical pan
  const short = { scrollTop: 0, scrollHeight: 300, clientHeight: 400 };
  expect(shouldBlockTouchMove(short, 0, -10)).toBe(true);
  expect(shouldBlockTouchMove(short, 0, 10)).toBe(true);

  // Scrollable editor allows scrolling inside bounds, blocks overscroll at edges
  const atTop = { scrollTop: 0, scrollHeight: 1200, clientHeight: 400 };
  expect(shouldBlockTouchMove(atTop, 0, 10)).toBe(true); // pulling down at top
  expect(shouldBlockTouchMove(atTop, 0, -10)).toBe(false); // scrolling down into content

  const inMiddle = { scrollTop: 300, scrollHeight: 1200, clientHeight: 400 };
  expect(shouldBlockTouchMove(inMiddle, 0, 10)).toBe(false);
  expect(shouldBlockTouchMove(inMiddle, 0, -10)).toBe(false);

  const atBottom = { scrollTop: 800, scrollHeight: 1200, clientHeight: 400 };
  expect(shouldBlockTouchMove(atBottom, 0, -10)).toBe(true); // pulling up at bottom
  expect(shouldBlockTouchMove(atBottom, 0, 10)).toBe(false); // scrolling back up
});
