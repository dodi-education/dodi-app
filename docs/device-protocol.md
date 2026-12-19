# Device protocol

How a dodi device talks to the platform and to the AI. Two devices exist:

| `kind` | What it is | Key it holds | Children |
|---|---|---|---|
| `explorer` | the small dodi without a screen | its child's key | exactly one |
| `orb` | the dodi Orb, which stays at home | the family key | those a parent allows |

The platform stores only sealed data. It never sees a conversation, a key or the pairing secret. Reference code is in `core/crypto`, `core/vault`, `core/protocol` and `core/ai`, and `src/platform_client` in the [dodi-orb](https://github.com/dodi-education/dodi-orb) repository is a complete device in Python. The files in `core/protocol/test-vectors/` let another implementation (dodi-orb, C firmware) prove that it matches; dodi-orb keeps a copy of them, so change both.

| Vectors | Covers |
|---|---|
| `device-pairing.json` | codes, QR format, proofs |
| `device-data.json` | identity, challenge, key wrap, sealed fields, persona grant, values that must not open |
| `device-prompts.json` | filling in the prompt templates |

Binary values are base64url without padding. Text is UTF-8. Requests and answers are JSON over HTTPS; certificates must be checked.

## Building blocks

- **Sealed value:** `enc:v1:<key id>:<nonce>:<ciphertext>`, XChaCha20-Poly1305, 24 byte random nonce, the 16 byte tag at the end of the ciphertext, no additional data. `key id` is `k1` (family), `kid-…` or `persona-…`. A value without `enc:v1:` is plaintext (the built-in personality).
- **A value sealed with a key the device doesn't have is never "empty".** Fetch the keys again; never save over it.
- **HKDF:** SHA-256, no salt, 32 bytes unless noted.
- **Wrapped key:** `{v:1, scheme:"kem", alg:"ml-kem-768", kemCiphertext, nonce, ciphertext}`. The 32 byte key is sealed (XChaCha20-Poly1305) under HKDF(ML-KEM shared secret, info `dodi/kem-wrap/v1`).
- **Identity:** an ML-KEM-768 and an ML-DSA-65 key pair, made on the device. They may be derived from one stored 32 byte seed: the KEM seed is HKDF(seed, `dodi/device-seed/kem/v1`, 64 bytes), the signing seed HKDF(seed, `dodi/device-seed/sign/v1`). `deviceId` is 16 to 64 characters from `A-Za-z0-9-`, random.

## Pairing

The parent's app creates a code. It is valid for ten minutes and works once.

1. **Code.** Explorer, a QR code: `dodi1:e:<lookup id>:<secret>:<ssid>:<password>` (name and password base64url, password empty for an open network). Orb, typed: `XXXX-XXXX-XXXX`, the first four characters are the lookup id, the rest is the secret. Letters and digits except I, L, O and 0; ignore case, spaces and dashes.
   `dodi1:w:<ssid>:<password>` only adds a Wi-Fi network. `dodi1:g:…` is reserved for games. Ignore anything else.
2. **Proof keys.** Root: the explorer's secret as bytes; the orb's is Argon2id(secret, salt = first 16 bytes of SHA-256(`dodi/pairing/salt/v1:<lookup id>`), t=3, m=64 MiB, p=4, 32 bytes). Device key = HKDF(root, `dodi/pairing/device/v1`), family key = HKDF(root, `dodi/pairing/family/v1`).
3. **Redeem.** `POST /api/device-setups/redeem` with `{kind, lookup_id, device_id, kem_public_key, sign_public_key, kem_key_signature, proof, name?}`.
   `kem_key_signature` signs `"dodi/device-keys/v1" 0x00 deviceId 0x00 <raw KEM public key>`. `proof` is HMAC-SHA-256 with the device key over the parts below.
4. **Wait.** `POST /api/device-setups/status` with `{lookup_id, device_id}` every two seconds: `waiting`, `cancelled`, or `completed` with `account_id`, `kid_id` and `delivery: {key_id, wrap, proof}`.
5. **Check, then keep.** Verify `delivery.proof` with the family key before unwrapping. Store account id, child id, key id, the key and the **family proof key** (needed when keys change). Forget the secret.

Signed parts are length-prefixed: for the label and then each part, 4 bytes big-endian length followed by the bytes.

| Proof | Label | Parts |
|---|---|---|
| device | `dodi/pairing/device-proof/v1` | kind, lookup id, device id, KEM key, signing key, key signature |
| family | `dodi/pairing/key-proof/v1` | device id, account id, child id, key id, `kemCiphertext`, `nonce`, `ciphertext` |

Refusals: 404 `NOT_FOUND`, 409 `CODE_USED`, 410 `EXPIRED`, 429.

## Signing in

1. `POST /api/authorized-clients/challenge` `{deviceId}` gives `{nonce}`, valid for two minutes.
2. `POST /api/authorized-clients/token` `{deviceId, nonce, signature}` gives `{token}`. The signature is ML-DSA-65 over the nonce's text.

Send it as `Authorization: Bearer <token>`. It lasts 15 minutes; sign in again on a 401. The device is checked against the database on every request.

**Being removed.** A 401 whose body has `"code": "DEVICE_UNPAIRED"` means a parent removed the device. It then erases its keys, the child's data and its Wi-Fi networks. **Nothing else may cause that**: not another 401, not a 404 or 500, not a missing network. A device disconnects itself with `DELETE /api/authorized-clients/self`.

## Routes a device may use

| Route | |
|---|---|
| `GET /api/authorized-clients/self` | kind, name, `kid_ids`, the explorer's current `kid_key` |
| `GET /api/authorized-clients/self/context` | everything for a conversation |
| `GET /api/authorized-clients/self/events` | live channel |
| `GET /api/kids`, `GET /api/kids/<id>` | only its children |
| `GET`, `POST /api/kids/<id>/transcripts` | conversations |
| `GET /api/kids/<id>/memories`, `POST /api/kids/<id>/memory-sync` | memory |
| `GET /api/vault/keys`, `GET /api/vault/data-keys` | orb only |

Everything else answers 403. `platform/src/lib/device-routes.test.ts` holds the complete list.

## Context

`GET /api/authorized-clients/self/context?kid=<id>&date=<YYYY-MM-DD>&prompts=<version>`, all parameters optional. `kid` defaults to the child chosen when pairing, `date` is the child's local day.

```jsonc
{
  "account_id": "…",
  "kid": { "id", "display_name", "birthdate", "language",
           "parent_notes", "memory", "memory_version", "date_preferences" },
  "companion_name_enc": "enc:v1:…",        // the companion's own name, or null
  "persona": { "id", "name", "soul" },     // plaintext for the built-in one
  "persona_grant": { "key_id", "key_enc" },// the persona's key, or null
  "day": { "local_date", "version", "content_enc" }, // null: nothing yet today
  "models": { "voice": { "provider", "model", "voice" },
              "thinking": { "provider", "model" } },  // null: no dodi AI here
  "prompts": { … }                         // only { "version" } if unchanged
}
```

`persona_grant.key_enc` opens with the child's key to `{"v":1,"id","kind":"persona","subject":<persona id>,"key"}`. Use the key only if `id` and `subject` match.

**Prompts** contain no personal data. Keep the parts whose condition holds, join them with a line break, then replace each `{{name}}` once. Text that was just filled in is not searched again. Conditions, placeholders and language names: `core/ai/src/device-prompts.ts`.

## Live channel

`GET /api/authorized-clients/self/events`, server-sent events. The data is always `{}`.

| Event | Do |
|---|---|
| `ready` | connected; load the context once |
| `context_changed` | load the context again, at the latest before the next conversation |
| `unpaired` | sign in once more. Erase only if that answers `DEVICE_UNPAIRED` |
| `call` | reserved |

Ignore unknown events. A comment line arrives every 30 seconds; after 90 seconds of silence, reconnect. The server ends the connection after an hour. Wait 5 seconds before reconnecting, doubling up to 5 minutes. Without a channel, ask for the context every 5 minutes.

## A conversation

1. Load the context (or use the one at hand if no `context_changed` came since).
2. `POST https://ai.dodi.app/api/device/voice-token` with the same bearer gives `{provider:"xai", token, expiresAt}`, valid for five minutes. Connect to `wss://api.x.ai/v1/realtime?model=<models.voice.model>` with the subprotocol `xai-client-secret.<token>`. The sound goes to xAI directly, not through dodi's servers.
3. During the conversation, save each finished turn: `POST /api/kids/<id>/transcripts`

   ```jsonc
   { "localDate": "2026-12-17",
     "personaId": "…",
     "contentEnc": "…",       // the whole day, sealed: {"v":1,"entries":[{id,role,text,occurred_at}]}
     "expectedVersion": 3,    // the version the day was read at, 0 = none yet
     "entries": [{ "id", "role": "kid" | "dodi", "content_enc", "occurred_at" }] } // only new turns
   ```

   Ids are UUIDs made on the device, so repeating a request is harmless. **409 `VERSION_CONFLICT`** means another device saved the day: the answer holds the stored day as `transcript`. Merge by entry id, sort by time, try again with its version. Nothing is lost that way.
4. Afterwards, update the memory. The apps and the Orb only process days that are over; today stays open until tomorrow.

## Updating the memory

1. `POST https://ai.dodi.app/api/device/thinking-key` gives `{provider:"venice", apiKey, expiresAt}`, valid for about ten minutes. Use `models.thinking.model` at `https://api.venice.ai/api/v1/chat/completions`.
2. Load the open days (`GET …/transcripts?status=open`) and the memories (`GET …/memories?status=active&includeSources=1`). Ask the model with `prompts.memory` as the system instruction. The question's layout and the answer's handling: `core/client-state/src/memory-update.ts`. An answer that isn't the JSON asked for (a refusal, cut off) is thrown away, never saved as the memory.
3. `POST /api/kids/<id>/memory-sync`, everything in one transaction:

   ```jsonc
   { "creates": [{ "id", "content_enc", "category", "sources": [{ "id", "transcript_entry_id", "relation" }] }],
     "reinforces": [{ "memoryId", "sources": [ … ] }],
     "discards": [{ "memoryId", "transcriptEntryId" }],
     "processedTranscripts": [{ "id", "version" }],  // as read; a day that grew stays open
     "expectedMemoryVersion": 7,
     "memoryDossierEnc": "enc:v1:kid-…" }
   ```

   **409 `MEMORY_CHANGED`**: nothing was saved. Load everything again and repeat once.

If any of this fails, leave the day open. The parents' app or the next conversation finishes it.

Refusals from `ai.dodi.app`: 402 `insufficient_balance`, 403 `key_locked`, 401 (with `DEVICE_UNPAIRED` as above), 429. An explorer says that it can't talk right now and that a parent should look at the app; it never mentions money to a child.

## Keys change

A parent can replace a child's key, for example after a device was lost. The old key then opens nothing new.

1. The live channel sends `context_changed`, or a value names a key id the device doesn't have, or saving answers 409 `KEY_OUTDATED`.
2. Explorer: `GET /api/authorized-clients/self`. `kid_key` is `{key_id, wrap, proof}`. Orb: `GET /api/vault/data-keys`.
3. Check the proof with the stored family proof key, over the account and child known from pairing. If it fails, keep the old key and don't use the new one.
4. Load the context again. Re-seal anything not sent yet with the new key.

## Calls (not built)

The event name `call` is reserved. Calls between dodis will be end-to-end encrypted and go through dodi's own relay. An explorer can already open its child's friend keys, and `SealedEnvelope` (`core/protocol/src/envelope.ts`) can carry a call request that only the friend's device reads.
