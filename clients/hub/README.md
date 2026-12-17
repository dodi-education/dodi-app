# dodi-hub

The service on a [dodi-bot](https://github.com/birkeal/dodi-bot) (Raspberry Pi) that connects it to a family on dodi. The bot's own program keeps the microphone, speaker and screen; the hub does everything that needs the family's key:

- pairing with the code from the app (Settings > Access > Add device)
- opening the child's profile, companion and memory for a conversation
- saving conversations, sealed, and bringing finished days into the memory
- short-lived dodi AI access (it never gets an API key)
- forgetting the family as soon as a parent removes the device

It speaks the protocol in [`docs/device-protocol.md`](../../docs/device-protocol.md) and uses the same shared code as the apps, so it's also the reference for other devices.

## Running it

```bash
pnpm --filter @dodi-education/hub dev     # from source
pnpm --filter @dodi-education/hub build   # one file: dist/dodi-hub.js
pnpm --filter @dodi-education/hub test
```

On a bot, `dodi-bot/scripts/install.sh` installs the released package as `dodi-hub.service`, or your own build with `--hub-file dist/dodi-hub.js`.

| Variable | Default |
|---|---|
| `DODI_API_URL` | `https://platform.dodi.app` |
| `DODI_AI_URL` | `https://ai.dodi.app`; empty = no dodi AI (self-hosted) |
| `DODI_HUB_DATA` | systemd's state directory, else `~/.local/share/dodi-hub` |
| `DODI_HUB_SOCKET` | `dodi-hub.sock` in systemd's runtime directory, else `$XDG_RUNTIME_DIR` |

## The local socket

One JSON object per line on a Unix socket only the same user can open. After connecting, and after every change, the hub sends `{"event":"state","state":{"status","error","kids","activeKidId"}}`; `status` is `unpaired`, `pairing` or `paired`.

| Request | |
|---|---|
| `pair {code}` | redeem a typed code; the outcome arrives as state |
| `unpair` | disconnect from the family and forget it |
| `select_kid {kidId}` | which child to talk to |
| `conversation_start` | instructions, greeting and a voice token, or why there is none |
| `conversation_round {role, text, occurredAt}` | one finished turn, `kid` or `dodi` |
| `conversation_end` | save the rest, update the memory |

Requests carry an `id`, answers repeat it with `result` or `error`.

## What is on disk

`hub.json` holds the device's identity and the family's key wrapped to it, `outbox.json` turns that are not saved yet (readable, usually for less than a second, longer while offline). Both are in a directory only the service's user can read. Whoever takes the SD card can open them, so a lost bot should be removed in the app right away.
