import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Bug: a parent could not enter the parent view while the kid picker was open.
 * A PIN-locked profile forces the picker open until its puzzle is solved, so
 * the parent had to solve the kid's puzzle first.
 *
 * The header's popovers (the kid picker, the volume flyout) are native Modals:
 * a Modal is a window of its own over the whole screen, so the header's lock
 * under it gets no touches. On the web they are plain positioned elements and
 * the "Parent" link stays clickable.
 *
 * Each header popover therefore draws the parent link again inside its Modal,
 * at the spot of the header's one (`ParentLinkOverlay`), and the header and
 * the overlay share one `ParentLink`, so both do the same thing.
 */
const SRC = resolve(__dirname);
const read = (path: string): string => readFileSync(resolve(SRC, path), "utf8");

/** The source between `<Modal` and `</Modal>`. */
function modalBlock(source: string): string {
  const from = source.indexOf("<Modal");
  const to = source.indexOf("</Modal>");
  return from === -1 || to === -1 ? "" : source.slice(from, to);
}

/** The header popovers that open in a native Modal. */
const HEADER_POPOVERS = ["components/kid/kid-switcher.tsx", "components/kid/companion-volume-control.tsx"];

describe("the parent link stays reachable while a kid header popover is open", () => {
  it.each(HEADER_POPOVERS)("%s draws the parent link inside its Modal", (path) => {
    expect(modalBlock(read(path))).toContain("<ParentLinkOverlay");
  });

  it("the kid picker's parent link is not switched off while a locked profile is gated", () => {
    const block = modalBlock(read("components/kid/kid-switcher.tsx"));
    const from = block.indexOf("<ParentLinkOverlay");
    expect(from).toBeGreaterThan(-1);
    const tag = block.slice(from).split("/>")[0] ?? "";
    expect(tag).not.toMatch(/disabled|needsPin/);
  });

  // Drawn after the backdrop, so it lies above it. And inside the popover's modal container:
  // VoiceOver skips the siblings of an `accessibilityViewIsModal` view, so as a sibling of
  // that view the link would be unreachable for screen readers.
  it.each(HEADER_POPOVERS)("%s draws it above the backdrop, inside the modal container", (path) => {
    const block = modalBlock(read(path));
    const backdrop = block.indexOf('className="absolute inset-0"');
    // The prop on a line of its own (the comment above the container names it too).
    const container = block.search(/^\s*accessibilityViewIsModal$/m);
    const link = block.indexOf("<ParentLinkOverlay");
    expect(backdrop).toBeGreaterThan(-1);
    expect(container).toBeGreaterThan(backdrop);
    expect(link).toBeGreaterThan(container);
    // The container's own tag: it lets touches outside the popover and the link through to the backdrop.
    const containerTag = block.slice(block.lastIndexOf("<View", container), block.indexOf(">\n", container));
    expect(containerTag).toContain('pointerEvents="box-none"');
    // The link comes after the popover, as the container's last child (the block ends before `</Modal>`).
    expect(block.slice(link).replace(/\s+/g, " ").trim()).toBe("<ParentLinkOverlay /> </View>");
  });

  it("the header registers its link, so the overlay knows where to draw", () => {
    expect(read("components/kid/kid-chrome.tsx")).toMatch(/<ParentLink ref=\{registerParentLink\}/);
    expect(read("components/kid/parent-link.tsx")).toContain("getParentLinkRect");
  });

  it("the header and the overlay share one ParentLink", () => {
    expect(read("components/kid/kid-chrome.tsx")).toContain("<ParentLink");
    const link = read("components/kid/parent-link.tsx");
    expect(link).toMatch(/export function ParentLink\b/);
    expect(link).toMatch(/export function ParentLinkOverlay\b/);
    // Entering the parent view ends the voice session and goes to the parent area (behind its PIN gate).
    expect(link).toContain("endVoiceSession()");
    expect(link).toContain('"/parent/dashboard"');
  });
});
