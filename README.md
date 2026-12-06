# Cairn

One person's agent harness control plane, in the spirit of t3code and built on pi-durable: a brain at home, arms in the cloud. Hand work to agents from any device, walk away, and come back to results an outside judge has already checked.

## Where it stands

The brain runs on the Beelink as a user unit, the web app is served at `code.gneiss.run` behind the owner check, and threads, subagents, workflows and approvals are durable on pi-durable. Stones on Cloudflare are not built.

## Where to read

- `AGENTS.md`: how the repository works, the rules every change follows, and where the kickoff was amended.
- `GLOSSARY.md`: Cairn's words.
- `docs/coding-standards.md`: the standard.
- `docs/golden/thread-states.md`: every state a thread can be in and the word the UI shows for it.
- `ops/executor/NOTES.md`: running and upgrading Executor.

## Running it

Node 26.11 or later and pnpm (the version in `package.json`).

```sh
pnpm install
pnpm check   # the gate: format, lint, typecheck and test; one line when it passes
pnpm dev     # a dev brain and the web client on ephemeral loopback ports, never the deployed 3774
pnpm ship    # this checkout onto the live brain, committed or not; rolls back if it does not come up
```

Steps only the user can do (logins, consent, Caddy edits) are wizard scripts under `ops/wizards/`.
