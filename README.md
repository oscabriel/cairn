# Cairn

One person's agent harness control plane, in the spirit of t3code and built on pi-durable: a brain at home. Hand work to agents from any device, walk away, and come back to the results.

## Where it stands

The brain runs on the Beelink as a user unit and serves the web app at `code.gneiss.run`. Each device pairs with the brain once and holds its own token. Threads, subagents, workflows and approvals are durable: the domain's events are in `domain.sqlite`, and pi-durable's conversations are in `brain.sqlite`.

## What is where

- `apps/server`: the brain. It serves the API, the transcript streams and the built web app.
- `apps/web`: the web app, built on `effect/ui`.
- `apps/cli`: the `cairn` CLI, which starts a brain, pairs devices, connects providers, links Executor, lists, shows and messages threads, and lists, shows and stops workflow runs.
- `packages/domain`: the aggregates, views, sagas and policies, with `packages/domain-sqlite` storing them. Its `wire/` folder holds the wire schemas: what the brain and its clients send each other.
- `packages/harness`: pi-durable, the providers, the tools, the credential vault and the Executor client.
- `packages/bridge`: the provider built on the Agent SDK.
- `packages/terminal` holds the terminal frames and Ghostty engine shared by the brain and web app.
- `packaging/`: how anyone runs a brain of their own.
- `ops/`: how this brain runs on the Beelink.

## Where to read

- `AGENTS.md`: how the repository works and the rules every change follows.
- `GLOSSARY.md`: Cairn's words.
- `docs/coding-standards.md`: the standard.
- `docs/golden/thread-states.md`: every state a thread can be in and the word the UI shows for it.
- `ops/executor/NOTES.md`: running and upgrading Executor.
- `packaging/README.md`: running a brain of your own.

## Running it

Node 26.11 or later and pnpm (the version in `package.json`).

```sh
pnpm install
pnpm check   # the gate: format, lint, typecheck and test; one line when it passes
pnpm dev     # a dev brain and the web client on ephemeral loopback ports, never the deployed 3774
pnpm ship    # this checkout onto the live brain, committed or not; rolls back if it does not come up
```

Pair only devices you trust with the brain’s host account. A paired device can start agents, open a shell as the brain’s user and pair other devices.

A new device needs a pairing code. On the brain's own machine, `node apps/cli/src/main.ts pair --uri` prints the first one; after that, a paired device issues them from Settings.

Steps only the user can do (logins, consent) are wizard scripts under `ops/wizards/`. `ops/wizards/executor-link.sh` gives the brain its Executor grant.
