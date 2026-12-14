import { useRouter } from "expo-router";
import { type Ref, useEffect, useSyncExternalStore } from "react";
import { type LayoutChangeEvent, Pressable, type StyleProp, useWindowDimensions, type View, type ViewStyle } from "react-native";
import { useTranslations } from "use-intl";
import { kidChrome } from "@dodi/ui-recipes";

import { Icon } from "@/components/ui";
import { cn } from "@/lib/cn";
import { endVoiceSession } from "@/lib/kid-voice";
import { getParentLinkRect, remeasureParentLink, subscribeParentLinkRect } from "@/lib/parent-link-rect";

/**
 * The kid header's way back to the parent area (web: the "Parent" link in
 * components/kid/kid-chrome): just the lock, as the web's compact layout shows
 * it (a 44pt box). It does the switch itself, so the header's link and the
 * one a popover draws over it (`ParentLinkOverlay`) cannot differ.
 */
export function ParentLink({
  ref,
  style,
  onLayout,
}: {
  /** The header's link is measured through it (lib/parent-link-rect). */
  ref?: Ref<View>;
  style?: StyleProp<ViewStyle>;
  onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const t = useTranslations("nav");
  const router = useRouter();

  function switchToParent(): void {
    endVoiceSession();
    // The parent layout's PIN gate asks for the parent PIN (when one is set).
    router.replace("/parent/dashboard");
  }

  return (
    <Pressable
      ref={ref}
      accessibilityRole="link"
      accessibilityLabel={t("switchToParentView")}
      onPress={switchToParent}
      onLayout={onLayout}
      className={cn(kidChrome.parentLink, "active:opacity-70")}
      style={style}
    >
      <Icon name="lock" size={kidChrome.parentIcon.size} color="faint" />
    </Pressable>
  );
}

/**
 * The parent link, drawn again inside a header popover's Modal, exactly over
 * the header's one. A native Modal is a window of its own over the whole
 * screen, so the header under it gets no touches; without this a parent could
 * not leave the kid view while a popover is open, and the picker of a
 * PIN-locked profile stays open until its puzzle is solved.
 *
 * Render it after the Modal's backdrop, so it lies above it. Never gate it.
 */
export function ParentLinkOverlay() {
  const rect = useSyncExternalStore(subscribeParentLinkRect, getParentLinkRect);
  const { width, height } = useWindowDimensions();

  // A Modal mounts its content when it opens: measure then, and again after a
  // rotation (the header's own onLayout does not fire when only a parent of
  // the link moved).
  useEffect(() => {
    remeasureParentLink();
  }, [width, height]);

  // No kid header on screen (or not laid out yet): nothing to draw over.
  if (!rect) return null;

  return (
    <ParentLink
      style={{ position: "absolute", left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
    />
  );
}
