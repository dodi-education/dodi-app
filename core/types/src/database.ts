/**
 * Database types.
 *
 * `DB` (and the per-table interfaces) are generated from the live schema by
 * `pnpm --filter @dodi/platform db:codegen` into ./database.generated.ts; never
 * edit that file by hand. This module layers the app-facing aliases on top:
 * `Kid`, `Game`, `Account`, … are the read shapes (what a SELECT returns, with
 * timestamps as ISO strings), `*Insert` / `*Update` the write shapes (generated
 * columns optional). Anything that is not a plain table row (embedded
 * projections, literal unions, protocol cards) is declared here.
 */
import type { Insertable, Selectable, Updateable } from "kysely";

import type { UnlockedAssets } from "./milestones";

import type { DB } from "./database.generated";

export type {
  DB,
  Json,
  JsonArray,
  JsonObject,
  JsonPrimitive,
  JsonValue,
} from "./database.generated";
import type { Json } from "./database.generated";

/** The Kysely database schema (the generated `DB`). */
export type Database = DB;

type Row<T extends keyof DB> = Selectable<DB[T]>;
type Insert<T extends keyof DB> = Insertable<DB[T]>;
type Update<T extends keyof DB> = Updateable<DB[T]>;

// Convenience type aliases
export type Account = Row<"accounts">;
export type MemoryTier = "basic" | "advanced" | "full";
export type PlatformPlan = Row<"platform_plans">;
export type PlatformPlanInsert = Insert<"platform_plans">;
export type PlatformPlanTranslation = Row<"platform_plan_translations">;
export type PlatformConfig = Row<"platform_config">;
export type AiUsageLog = Row<"ai_usage_logs">;
export type AiUsageLogInsert = Insert<"ai_usage_logs">;
/** @deprecated Prefer AiUsageLog — alias kept for gradual call-site updates. */
export type UsageEvent = AiUsageLog;
/** @deprecated Prefer AiUsageLogInsert */
export type UsageEventInsert = AiUsageLogInsert;
export type ErrorLog = Row<"error_logs">;
export type ErrorLogInsert = Insert<"error_logs">;
/**
 * Slim persona projection embedded in kid read shapes ("data travels with the
 * row that owns it"): the API joins it server-side (through the companion's
 * persona_id FK) so clients never fetch /api/personas just to label a kid.
 * Excludes the heavy `soul` doc; AI flows load the full persona at session
 * start. `name` is E2EE ciphertext for account personas (decrypted in
 * decryptKid).
 */
export interface KidActivePersona {
  id: string;
  name: string;
  account_id: string | null;
  is_system_default: boolean;
}
export type Companion = Row<"companions">;
export type CompanionInsert = Insert<"companions">;
export type CompanionUpdate = Update<"companions">;
export type CustomTrick = Row<"custom_tricks">;
export type DeviceSetup = Row<"device_setups">;
/** A family's own avatar or accessory (.glb sealed in glb_enc; name/meta sealed too). */
export type CharacterAsset = Row<"character_assets">;
export type CharacterAssetInsert = Insert<"character_assets">;
export type CharacterAssetUpdate = Update<"character_assets">;
export type CharacterAssetKind = CharacterAsset["kind"];
/** The list / write-response shape: no sealed file (large), no account id. */
export type CharacterAssetSummary = Omit<CharacterAsset, "glb_enc" | "account_id">;
/** Feedback a parent sends the dodi team from the app (plaintext, sent to the operator). */
export type FeedbackMessage = Row<"feedback_messages">;
export type FeedbackCategory = FeedbackMessage["category"];
export type FeedbackClientPlatform = FeedbackMessage["client_platform"];
/** The optional image attached to a feedback message (plaintext, one per message). */
export type FeedbackMessageImage = Row<"feedback_message_images">;
export type FeedbackImageContentType = FeedbackMessageImage["content_type"];
/**
 * A companion as embedded in the kid read shape. `name_enc` / `look_enc` are
 * enc:v1 ciphertext on the wire (NULL = the catalog model's stock name /
 * default look); `persona` is the slim persona projection (NULL = the system
 * default persona). decryptKid opens it into a DecryptedKidCompanion.
 */
export interface KidCompanion {
  id: string;
  persona_id: string | null;
  name_enc: string | null;
  look_enc: string | null;
  created_at: string;
  persona: KidActivePersona | null;
  /** Client-only: the opened name_enc (decryptKid). NULL = the stock name. */
  name?: string | null;
  /** Client-only: the opened look_enc JSON (decryptKid), unsanitized. NULL = defaults. */
  look?: Json | null;
}
/**
 * Kid API read shape: companions travel with the kid, oldest first.
 * `active_persona` is derived through the active companion (kept so persona
 * readers don't need to know about companions). Write shapes (Insert/Update)
 * take plain FK ids.
 */
export type Kid = Omit<Row<"kids">, "avatar_config"> & {
  active_persona: KidActivePersona | null;
  companions: KidCompanion[];
  /** enc:v1: ciphertext on the wire; the decrypted { color, avatar } object client-side. */
  avatar_config: Json | null;
  /**
   * Client-only: the opened unlocked_assets_enc (decryptKid), the rewards this
   * kid unlocked by playing. Absent until decrypted; empty when none.
   */
  unlocked_assets?: UnlockedAssets;
};
export type Persona = Row<"personas">;
export type Game = Row<"games">;
export type GamePlay = Row<"game_plays">;
export type GamePlayInsert = Insert<"game_plays">;
export type GamePlayUpdate = Update<"game_plays">;
export type GameSnapshot = Row<"game_snapshots">;
export type GameSnapshotInsert = Insert<"game_snapshots">;
export type GameSnapshotUpdate = Update<"game_snapshots">;
/** own = saved by the kid; received = sealed to them by a friend (share). */
export type SnapshotOrigin = "own" | "received" | "autosave";
export type Activity = Row<"activities">;
export type ActivityInsert = Insert<"activities">;
/** @deprecated Prefer Activity */
export type EventLog = Activity;
/** @deprecated Prefer ActivityInsert */
export type EventLogInsert = ActivityInsert;

export type Transcript = Row<"transcripts">;
export type TranscriptInsert = Insert<"transcripts">;
export type TranscriptUpdate = Update<"transcripts">;
export type TranscriptEntry = Row<"transcript_entries">;
export type TranscriptEntryInsert = Insert<"transcript_entries">;
export type Memory = Row<"memories">;
export type MemoryInsert = Insert<"memories">;
export type MemoryUpdate = Update<"memories">;
export type MemorySource = Row<"memory_sources">;
export type MemorySourceInsert = Insert<"memory_sources">;
export type MemoryRelation = "supports" | "contradicts";
export type MemoryStatus = "active" | "discarded";
export type MemoryDiscardedBy = "system" | "parent";
export type TranscriptStatus = "open" | "processed";
export type TranscriptEntryRole = "dodi" | "kid";

/**
 * Slim transcript-entry projection embedded in memory-source read shapes
 * (?includeSources=1) so dossier citations resolve without a second fetch.
 * content_enc stays E2EE ciphertext; decryption is client-side.
 */
export interface MemorySourceEntryRef {
  id: string;
  role: TranscriptEntryRole;
  content_enc: string;
  occurred_at: string;
}

/** Read shape of a memory source with its cited entry embedded (may be null if the entry row is gone). */
export interface MemorySourceWithEntry extends MemorySource {
  entry: MemorySourceEntryRef | null;
}
/** A login's membership in a family (n:m): who may act as which account. */
export type AccountMember = Row<"account_members">;
export type AccountMemberRole = AccountMember["role"];

/**
 * The caller's own side of the family they act as (GET /api/account,
 * `member`): their role and the settings that belong to the person rather
 * than the family. Null for device requests.
 */
export interface AccountMemberView {
  user_id: string;
  role: AccountMemberRole;
  /** Role `member` only: what they may do (agent scope vocabulary). */
  scopes: string[];
  /** The person's UI and email language (user_settings). */
  language: string;
  /** The person's email toggles for this family. */
  notification_preferences: Json;
}

/** Something that can open the family vault: a browser, the app, the orb or an agent. */
export type AuthorizedClient = Row<"authorized_clients">;
export type AuthorizedClientInsert = Insert<"authorized_clients">;
export type AuthorizedClientUpdate = Update<"authorized_clients">;
export type AuthorizedClientKind = AuthorizedClient["kind"];
export type AuthorizedClientStatus = "pending" | "active" | "revoked";

/** An audio call between two clients of a family. Metadata only: the platform never has the audio or the call key. */
export type Call = Row<"calls">;
export type CallStatus = Call["status"];
/** One device asked to ring for a call. */
export type CallRing = Row<"call_rings">;
export type CallRingStatus = CallRing["status"];

export type InviteCode = Row<"invite_codes">;
export type InviteCodeInsert = Insert<"invite_codes">;
export type InviteCodeUpdate = Update<"invite_codes">;
export type InviteCodeRedemption = Row<"invite_code_redemptions">;

export type NewsletterSignup = Row<"newsletter_signups">;
export type NewsletterSignupInsert = Insert<"newsletter_signups">;

/** Registration gate controlled by the platform's REGISTRATION_MODE env var. */
export type RegistrationMode = "open" | "invite" | "closed";

/**
 * Which screenshot service the Game Studio's visual check uses:
 * `off` = no game code leaves the browser; `dodi` = the platform's worker;
 * `custom` = a self-hosted service speaking the same contract.
 */
export type GameScreenshotServiceMode = "off" | "dodi" | "custom";

/**
 * Shape of `accounts.game_screenshot_service` (jsonb). `mode` is plaintext so
 * the platform can enforce the opt-in; the custom URL is an `enc:v1:` field
 * sealed client-side, since only the browser ever calls it.
 */
export interface GameScreenshotServiceSettings {
  mode: GameScreenshotServiceMode;
  customUrlEnc?: string;
}

/**
 * Shape of `accounts.interface_preferences` (jsonb): plaintext look-and-feel
 * toggles. Opt-out: an absent key reads as the client default.
 */
export interface InterfacePreferences {
  /** Render the companion as the 3D character (false ⇒ the 2D artwork). */
  is_3d_enabled?: boolean;
}
export type KidInsert = Insert<"kids">;
export type KidUpdate = Update<"kids">;

export type Friendship = Row<"friendships">;
export type FriendshipInsert = Insert<"friendships">;
export type FriendshipUpdate = Update<"friendships">;

/** Lifecycle of a friendship. See @dodi/protocol friend-card + friends service. */
export type FriendshipStatus =
  | "pending"
  | "awaiting_parent"
  | "accepted"
  | "rejected"
  | "blocked";

/**
 * The minimal identity a kid reveals with a friend *request* — shown to the
 * addressee so they can decide. Sealed to the addressee's kid KEM key.
 */
export interface FriendPreviewCard {
  displayName: string;
  avatarConfig: Json | null;
}

/**
 * The full card exchanged once a friendship is `accepted` — adds birthdate.
 * Sealed to the recipient kid's KEM key; server gates delivery by status.
 */
export interface FriendCard extends FriendPreviewCard {
  birthdate: string | null;
}

export type PersonaInsert = Insert<"personas">;
export type PersonaUpdate = Update<"personas">;
export type GameInsert = Insert<"games">;
export type GameUpdate = Update<"games">;
export type GameVersion = Row<"game_versions">;
export type GameVersionInsert = Insert<"game_versions">;
export type GameSharing = Row<"game_sharings">;
export type GameSharingInsert = Insert<"game_sharings">;
export type GameSharingUpdate = Update<"game_sharings">;
export type GameFavorite = Row<"game_favorites">;
export type GameFavoriteInsert = Insert<"game_favorites">;
export type GameTranslation = Row<"game_translations">;
export type GamePublicationRequest = Row<"game_publication_requests">;
export type GamePublicationRequestInsert = Insert<"game_publication_requests">;
export type GamePublicationRequestUpdate = Update<"game_publication_requests">;

/** Better Auth rows (platform-internal; never exposed through the API). */
export type AuthUser = Row<"auth_users">;
export type AuthSession = Row<"auth_sessions">;
