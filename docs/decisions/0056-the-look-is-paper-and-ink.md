---
status: accepted
gate: the user approves a look round drawn in it and `node judges/look.ts freeze <n>` records it, with `judges/contrast.test.ts` green on its tokens and `pnpm check` green on the branch
---

# The look is paper and ink

The user found the Stone look flat and uninspired (2026-11-13). Three prototypes were put to them (`~/Developer/agent-artifacts/cairn/v2/look/overhaul/`): one of depth and material, one of live data, one editorial. They kept the first one's polish without its depth effects, the second one's trace bar without its lights and meters, and nothing of the third. The brief is `~/Developer/agent-artifacts/cairn/v2/look/paper-and-ink/`.

Decided by the user on 2026-11-13:

1. **Two values.** Off-white (`#fafafa`) and a neutral off-black (`#111111`), trading places at night, with three depths of ink between them. The language is borrowed from the user's own oscargabriel.dev (its DESIGN.md), without its serif, small caps or book layout.
2. **One sheet.** Every surface is the paper, and `--surface-sunken` is the one fill, the wash. There is no shadow, gradient or blur: the elevation tokens keep their names and draw nothing, or the hairline around a menu, sheet or dialog. Regions are parted by a 1 px rule or by space.
3. **No accent hue.** The action is the ink as a fill. The four status tones are the only hue, in the portfolio's rubric hues (iron-gall blue, sepia, red, green); they colour a glyph and its word and never fill a ground, so the tone washes are clear.
4. **A tight corner** (amended 2026-11-14; 2 px everywhere before): 4 px on anything pressed, 6 px on a box that holds text (the composer, a card, a menu), 2 px on a small mark (inline code, a trace segment). Status glyphs and the spinner stay round.
5. **Geist Sans and Geist Mono**, self-hosted (`@fontsource-variable`, Latin and Latin Extended). Mono sets what is measured or typed (times, durations, counts, costs, paths, commands, code) and never a label: `MEASURED` in `ui/Classes.ts`.
6. **Phosphor icons, as a trial**, regular weight, in place of Lucide: `tools/phosphor.ts` writes `ui/Phosphor.ts` from the installed package, and the views keep their own names for the icons. `lucide` stays in the catalog until the trial ends, so going back is a change of import paths.
7. **The trace bar** under a fold line (`client-logic/FoldTrace.ts`, glossary: Trace bar). No lanes, status lights or per-row meters.
8. **The user judges the look**, on a look round. No model council.

## Ink (the user, 2026-11-14)

The first round re-skinned the thread screen and left its layout alone, which the user read as no overhaul. A second prototype, Ink (`~/Developer/agent-artifacts/cairn/v2/look/overhaul/?v=3`), carried the first two prototypes' structure in this look; the user approved it and asked for it built. What it changes in the client:

1. **The composer is a prompt line over a status line**, one box. The prompt line is a terminal's: a mark, the prompt (one line until more is typed), then the paperclip and send, an enter key in the ink. The status line under a hairline is in the code face and lower case: the model tag with its provider's mark, the mode, then the checkout and the branch, which were a strip under the box. The tags are still menus. On a phone the two controls of each line share it; before, all four shared one row (the user's 390 px notes of 2026-10-30, which `behaviour.ts`'s `composer-footer-390` held and now holds in the new shape).
2. **A provider's mark is drawn in the ink**, Claude's too. t3code draws it orange; here the status tones are the only hue.
3. **A sidebar row is one line**: mark, title, then one word or one age, never both. The status word in its tone when the thread waits on the user, is held or failed; its age while it works; nothing while it rests. The open row is on the wash with an ink bar at the sidebar's edge. The managed rows lose their indent and guide line.
4. **The rail's tiles are small** (32 px, a finger's on a coarse pointer): a letter in the code face, the selected letter tile filled with the ink, a selected favicon tile ringed. Cairn's mark, three stacked stones in the ink, heads the rail, and the favicon (`icons/favicon.svg`, ink on clear, following the system's scheme) and the app icons draw the same three (added 2026-11-14).
5. **The transcript is a ledger.** Where the chat column is 56rem or wider, every row starts after a 72 px gutter and a message's time stands in it; the composer and what sits on it start where the rows do. Narrower, there is no gutter and a time sits under its row. The user's message is on the wash at the left, not a bubble at the right.
6. **What sits on the docked composer is one box with it**: the banner for a subagent that asks takes the composer's width, a hairline and its tone's bar, and the two share an edge.

Left as they were, each for a reason the user can overrule: the header's Refresh and Scratch keep their words (U-15); the sidebar's foot keeps Usage and Settings with no meters (Ink drew a plan window, today's spend and the brain's latency there, which need streams the client does not hold open today); the pickers behind the tags keep the interface face.

## What it costs

- More requests on a cold load, the Latin files of the faces in use (29 KB and 23 KB). On a LAN the first is in flight before the app is interactive, which took `judges/load.ts` to 7 requests against its limit of 6; the judge no longer counts a `.woff2`, since a font is asked for when text first paints, alongside the app, and swaps in when it lands, so it adds no round trip to interactive. Every other request still counts.
- Phosphor's filled outlines weigh more than Lucide's strokes, and Ink's views add to them: the entry script is 324,272 B gzip, 1,200 B over the old ceiling of 323,072 B (Phosphor alone was 689 B over). The user raised `ENTRY_JS_BUDGET` to 330,752 B on 2026-11-14, to be revisited.
- Every frozen shot of rounds 5 to 13 drifts by design. The user approved look round 15 on 2026-11-14 and it is frozen (`judges/look/frozen/round-15.json`), which met this decision's gate.

## Not yet done

The settings and usage pages, the pickers, the work panel and the cards take the tokens and the corner but have not been redrawn. The sidebar's open row does not slide between rows as the prototype's does. Some file headers still name the Stone look.
