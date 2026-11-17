export {
  CharacterGestureRecognizer,
  DRAG_THRESHOLD_PX,
  type GestureEnd,
  type GestureRecognizerTarget,
} from "./character-gestures";
export {
  ACCESSORY_NAMES,
  parseCharacterFile,
  type AccessoryName,
  type CharacterFile,
} from "./character-files";
export {
  IDLE_POSE,
  characterPoseFor,
  type CharacterPose,
  type CompanionPose,
  type CompanionState,
} from "./character-pose";
export {
  CharacterStage,
  VIEW_HEIGHT,
  canvasScaleFor,
  type OutlineMode,
  type PoseChange,
  type StageLayout,
  type StageLook,
  type StageOptions,
  type TrickOutcome,
} from "./character-stage";
export * from "./character-catalog";
export * from "./character-look";
export * from "./motion-script";
export { MOTION_FPS, buildMotionClip, motionRotation, type MotionRig } from "./motion-clip";
export { CharacterView, VIEW_TARGET } from "./character-view";
export { rendererForContext } from "./context-renderer";
export {
  ACCESSORY_THUMBNAIL_PX,
  buildAccessoryThumbnail,
  renderThumbnailOffscreen,
  type AccessoryThumbnail,
  type OffscreenThumbnail,
} from "./accessory-thumbnail";
export {
  FIGURE_DECISION_BUDGET_MS,
  decideFigureMode,
  type FigureMode,
  type FigureModeInput,
} from "./figure-mode";
export { HullOutline, isOutlineHull } from "./hull-outline";
export { OutlinePass } from "./outline-pass";
export { decodePng, type DecodedImage } from "./png-decode";
export { characterMaterial, isDecalMaterial } from "./toon-materials";
export {
  CHARACTER_ASSET_LIMITS,
  KNOWN_SOCKETS,
  REQUIRED_BONES,
  validateCharacterAsset,
  type CharacterAssetInfo,
  type CharacterAssetKind,
  type CharacterAssetReport,
} from "./asset-validator";
export {
  CustomAssetError,
  addCustomAccessories,
  loadCustomAvatar,
  parseCustomAsset,
  type CustomAssetBytes,
} from "./custom-assets";
