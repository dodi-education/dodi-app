import type { View } from "react-native";

/** A window rect, as `measureInWindow` reports it. */
export interface ParentLinkRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where the kid header's parent link (the lock) sits on screen, as
 * lib/kid-nav-rects does for the nav items. The kid chrome registers the
 * link's view and re-measures it on every layout; the header popovers, which
 * open in a native Modal over the header, draw the link again at this rect
 * (components/kid/parent-link) and so listen for changes.
 */
let linkView: View | null = null;
let linkRect: ParentLinkRect | null = null;
const listeners = new Set<() => void>();

function setRect(next: ParentLinkRect | null): void {
  const prev = linkRect;
  if (prev === next) return;
  // An unchanged rect keeps its identity, so listeners don't re-render for nothing.
  if (
    prev &&
    next &&
    prev.left === next.left &&
    prev.top === next.top &&
    prev.width === next.width &&
    prev.height === next.height
  ) {
    return;
  }
  linkRect = next;
  listeners.forEach((listener) => listener());
}

/** The header link's view (a ref callback: `null` on unmount, so no header means no rect). */
export function registerParentLink(view: View | null): void {
  linkView = view;
  if (!view) setRect(null);
}

/** Re-measures the link: after a layout change (its onLayout), and when a reader needs a fresh rect. */
export function remeasureParentLink(): void {
  const view = linkView;
  if (!view) return;
  view.measureInWindow((left, top, width, height) => {
    // A detached or not-yet-laid-out view measures as zeros: keep the last rect.
    if (linkView === view && width > 0 && height > 0) setRect({ left, top, width, height });
  });
}

/** The link's last measured window rect, or `null` when no kid header is mounted (or not laid out yet). */
export function getParentLinkRect(): ParentLinkRect | null {
  return linkRect;
}

/** Calls `listener` whenever the rect changes; returns the unsubscribe. */
export function subscribeParentLinkRect(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
