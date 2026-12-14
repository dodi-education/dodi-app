/**
 * The space the kid's play view has for the game stage, as its layout reports
 * it. Two sizes are kept apart:
 *
 * - `box`: what the stage is fitted into (`fitStage`). The open keyboard does
 *   not shrink it: a game with a text field must not be resized (and re-laid
 *   out) the moment the kid starts typing.
 * - `viewHeight`: what is visible right now. While it is shorter than the
 *   stage (the keyboard is open, or the box is below the stage's height
 *   floor), the area scrolls.
 *
 * Pure (no react-native import): the play view feeds it layout events and the
 * test runs in Node.
 */
import type { StageBox } from "@dodi/games/stage";

export interface StageArea {
  box: StageBox;
  viewHeight: number;
}

/** The area after a layout of `width` x `height`; returns `current` itself when nothing changed. */
export function nextStageArea(
  current: StageArea | null,
  layout: StageBox,
  isKeyboardOpen: boolean,
): StageArea | null {
  const width = Math.round(layout.width);
  const height = Math.round(layout.height);
  // No width yet: nothing to fit a stage into.
  if (width <= 0) return current;

  // The keyboard took part of the area: the stage keeps its size.
  const isKeyboardShrink = isKeyboardOpen && !!current && current.box.width === width && height < current.box.height;
  const box = isKeyboardShrink ? current.box : { width, height };

  if (current && current.box.width === box.width && current.box.height === box.height && current.viewHeight === height) {
    return current;
  }
  return { box, viewHeight: height };
}
