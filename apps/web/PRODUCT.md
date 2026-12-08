# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person: the owner of the brain. They use Cairn on a desktop browser and on an iPhone as an installed PWA. They are a working programmer who runs coding agents all day and knows the vocabulary in `GLOSSARY.md`.

## Product Purpose

Cairn is one person's agent harness control plane. Its brain runs on the user's own machine (the Beelink) and keeps every conversation; the web app is where the user starts work in a project, reads what a thread did, answers what a thread asks, and keeps the brain configured. Success is that the user can hand work to a thread, walk away, and be brought back only when a thread needs them.

## Positioning

The brain is the user's own and lives on their own hardware. A project has one project thread that persists, rather than a pile of disposable chats. Threads can start subagents and workflows, and the user approves what matters.

## Operating Context

- A project is a folder on the brain's host. Each project gets one project thread; scratch is a thread with no project.
- A thread works through arms on the Beelink host, on models from the providers connected to the brain (today the bridge and OpenCode Go).
- The user answers approvals (a tool, a subagent, a workflow launch, a budget raise, a goal, a question) from the desk or the phone, and gets a push notification when a thread needs them.
- A device pairs once with a six-character code and holds its own token. More than one brain can be paired to a browser.
- Spend is tracked per thread and per workflow against budgets, and plan usage per provider.

## Capabilities and Constraints

- Built on `effect/ui`, not React. Views are TypeScript; there is no component library to adopt.
- Screens: onboarding and pairing, brain home, thread (transcript, composer, approvals, goal panel, work panel), scratch, usage, settings, not found.
- The composer shows the thread's model as a read-only chip today. Choosing a model per thread is wanted and not built.
- Settings holds providers and their models, Executor, authorized devices, peer brains, brain settings and this browser's preferences. Default, title and judge models are free-text fields today.
- Dark is the default theme and light exists.
- WebKit is checked by hand on the iPhone. Safe areas, the keyboard and the PWA shell matter.
- `GLOSSARY.md` is the vocabulary. Docs and pages use sentence-case headings and no em dashes.

## Brand Commitments

- The name is Cairn. There is no logo or mark yet.
- The user wants it to feel technical but approachable: clean, intuitive, modern, close to a native app.
- The user named three products as the craft bar: getbb.app, orca.dev and zeron.sh.
- What the user rejects in the current interface: it feels unfinished, too boxy, with too many hard borders and sizes that feel wrong.

## Evidence on Hand

- The running app (`pnpm dev`) and the live brain at `code.gneiss.run`.
- No screenshots, testimonials or marketing claims exist, and none should be invented.

## Product Principles

- The thread is the product. Chrome stays out of the way of reading and answering.
- What needs the user is always the loudest thing on screen, and nothing else competes with it.
- One vocabulary: a word in the interface means what the glossary says it means.
- The phone is a first-class place to answer, not a shrunken desktop.
