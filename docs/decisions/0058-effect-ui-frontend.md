---
status: proposed
gate: `pnpm check` green, with `Budget.test.ts` (one entry script, entry JS at most 330,752 B gzip, entry CSS at most 34,600 B gzip, no look catalogue in the build, every deferred view outside the entry) and `View.test.ts` (a recorded stream redraws no composer, typing redraws no thread page); then the browser judges that touch the client pass under the judge lock, `typing.ts` (no dropped or reordered key at 20 characters per second while a transcript streams, IME intact), `behaviour.ts` and `look.ts`
---

# Effect UI for the web client

Supersedes ADR 0011. The web client moves from Foldkit to `effect/ui`, the frontend that ships inside `effect` from 4.2.0 (the user, 2026-12-05, with the workspace's move to Effect 4.2.0). The look (ADR 0056), the hook contract the judges read (ADR 0040), the chunks a cold load never draws (ADR 0021) and the measured list (ADR 0041) carry over unchanged.

Foldkit pinned its own `effect` and was one maintainer's project (ADR 0011's risks). `effect/ui` is versioned with `effect` itself, so four Foldkit packages (`foldkit`, `@foldkit/ui`, `@foldkit/vite-plugin`, `@foldkit/oxlint-plugin`) leave the catalog and workspace manifests. Its kit (`effect/ui/kit`) gives the sheets their modal dialog, scroll lock and inert background, which Foldkit's UI package gave before.

The client is a tree of components rather than one Model with nested ones:

- The root (`View.ts`, `Update.ts`) holds the route, the connection, the shell and the outbox. Around the page it mounts the headless owner components that live for the page's whole life: this device's settings, push and the attachments every draft's tray holds.
- The frame (`Frame.ts`) binds the composer, the routed thread page, the scratch thread page and the request card as children (`Component.child`). It places the composer once at most, so there is never a second `composer-editor` on the page. What each child reports comes back to the root as its own Messages.
- A child draws again only when its own Model, its props or an owner component it reads changes, so a streamed thread item does not draw the composer and a keystroke does not draw the thread page. `View.test.ts` replays `streaming-tools.frames.json` through the mounted app to judge this.
- The settings and usage pages and the overlays a cold load never draws are `Component.lazy` chunks. Nothing imports them statically. `WarmChunks` fetches them a second after the interactive mark.
- The connection is a Subscription keyed on the epoch (none while backing off). The client comes from `CairnConnection.acquire`, so tests swap the socket for a fake client or none. Every call goes through `withBoundary` (T19).

## Consequences

- Tests use `effect/ui`'s own harnesses: `Story` for an update, `HtmlScene` for a view, and `HtmlPlay` over `TestHost` for the mounted app. The root's pure update keeps a small story kit of its own (`RootStory.ts`). Foldkit's Scene matchers and its Vitest setup are gone.
- A dev build logs each view or flush over 16 ms through `Renderer.slowPhases`, as `[effect/ui] Slow view: <ms>ms in <component> at <path>` and `[effect/ui] Slow flush: <ms>ms`. The typing judge counts both in place of Foldkit's slow-view warnings.
- The kit draws a modal sheet as an element with the dialog role in a top-layer portal, not a native `<dialog>`, and adds no scroll-lock style when the page already cannot scroll, which Cairn's body never does. The judges find a sheet's dialog by its role. They judge the lock by its effect: the page cannot scroll while the sheet is open, and the inline styles are back as they were once it closes.
- The keybinding module drops `toFoldkitKeys`. The shell matches `KeyboardEvent.key` against `shiftedShortcutKey`.
- Ports from t3code still cite `fe27e8e3` (ADR 0015). Port headers that name Foldkit as the source of an idea (the markdown AST, the measured list) keep naming it.
