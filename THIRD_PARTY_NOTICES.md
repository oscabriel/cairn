# Third-party notices

These notices were moved here from per-file headers when every comment was removed from Cairn's source. Each ported file used to open with a header naming the repository, path and commit it was drawn from and, when the source is MIT licensed, the MIT notice; this file now carries that record, read from the headers as they stood at commit `3696375`. `packages/bridge/UPSTREAM.md` holds the fuller account for the Claude bridge (`packages/bridge`), down to the cited line ranges.

Paths and commits in the tables are given as each file's header stated them. A source path without a repository prefix is relative to the source repository's root. "Ideas only" marks a file whose header said it takes an idea, a shape or a rule from the source and no text. "By way of cairn-v1" means the code reached Cairn through its own earlier build, which had ported it first.

## Contents

- pingdotgg/t3code
- elidickinson/pi-claude-bridge
- w-winter/dot314
- HazAT/ultimate
- earendil-works/pi
- nicobailon/pi-subagents
- hardbeat920/monocode
- foldkit/foldkit
- phosphor-icons/core
- anomalyco/opencode
- Ionic (Drifty Co.), through t3code
- Sources with no licence or used for ideas only
- Cairn's own earlier work
- Files the search matches that derive from nothing

## pingdotgg/t3code

- Repository: github.com/pingdotgg/t3code, pinned at `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` (a few files cite other commits, as their rows show).
- Licence: MIT.
- Copyright line as the headers give it: `MIT License. Copyright (c) 2026 T3 Tools Inc.`
- Notice text: from `LICENSE` at `fe27e8e3`.

```text
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from t3code

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/server/src/attachments/AttachmentStore.ts` | apps/server/src/attachmentStore.ts (`sweepStalePendingAttachments`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port in part (the pending sweep) |
| `apps/server/src/attachments/UploadRoute.ts` | apps/server/src/http.ts (`layerAttachmentUploadRoute`, lines 459 to 496) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/attachments/UploadTokens.ts` | apps/server/src/assets/AttachmentUpload.ts (`issueAttachmentUploadUrl`, `validateAttachmentUploadToken`); apps/server/src/auth/utils.ts (`signPayload`, `timingSafeEqualBase64Url`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/brain/HarnessSeam.ts` | packages/provider-core/src/server/ProviderAdapter.ts (ProviderAdapterV2) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | shape only; its event vocabulary not ported |
| `apps/server/src/brain/ThreadWindow.ts` | apps/server/src/orchestration-v2/threadHistoryPaging.ts (`THREAD_HISTORY_PAGE_POLICY`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (policy numbers) |
| `apps/server/src/brain/ThreadWire.ts` | apps/server/src/orchestration-v2/WireProjection.ts (the truncation marker and limits) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port in part |
| `apps/server/src/brain/conformance/Transcript.ts` | packages/provider-testing/src/replayTranscript.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only (format ideas only) |
| `apps/server/src/git/CheckpointCapture.ts` | apps/server/src/orchestration-v2/CheckpointCaptureService.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/git/Checkpoints.ts` | apps/server/src/vcs/GitVcsDriver.ts (lines 792-1384: `resolveGitCommonDir`, `captureCheckpoint`, `hasCheckpointRef`, `diffCheckpoints`, `listAuthoredPaths`, `deleteCheckpointRefs`); apps/server/src/checkpointing/Utils.ts (`checkpointRefForThreadTurn`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/git/Diffs.ts` | apps/server/src/checkpointing/Diffs.ts (`parseTurnDiffFilesFromNumstat`, `isGitImport`); apps/server/src/checkpointing/CheckpointDiffQuery.ts (`getTurnDiff`, `getFullThreadDiff`, `batchFilePaths`, the `[truncated]` marker) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/http/Http.ts` | apps/server/src/server.ts lines 295 to 314 | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (the server layer) |
| `apps/server/src/http/Ws.ts` | apps/server/src/ws.ts lines 3128 to 3270 | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (the socket lifecycle) |
| `apps/server/src/models/ModelsExtension.ts` | apps/server/src/mcp/OrchestratorMcpService.ts (`orchestrator_capabilities` and `listCapabilityModels`); packages/contracts/src/orchestratorMcp.ts | `3c59595a6449d8b04524ed7cb2b5dc04f17bae31` | port in intent |
| `apps/server/src/projects/FileSearch.ts` | apps/server/src/workspace/WorkspaceEntries.ts (the `git ls-files` listing and the folder entries) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port ("drawn from") |
| `apps/server/src/projects/ProjectFavicon.test.ts` | apps/server/src/project/ProjectFaviconResolver.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `apps/server/src/projects/ProjectFavicon.ts` | apps/server/src/project/ProjectFaviconResolver.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/projects/Projects.ts` | apps/server/src/orchestration-v2/ProjectStore.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/projects/RepoIdentity.ts` | packages/shared/src/git.ts (`parseGitConfigValue`, the section parsing of `parseOriginUrlFromGitConfig`); packages/source-control-github/src/server/gitHubRepositoryResolution.ts (the remote order of `selectGitHubBaseRepository`) | `5307c233b1f0ae72b8894dd39d94019aaf9e7cb8` | port, by way of cairn-v1 `apps/server/src/RepoIdentity.ts` at 1a5cd4a |
| `apps/server/src/projects/ScratchProject.ts` | apps/server/src/project/ManagedProjectFolders.ts (`folderWords`, `claimFreeFolder`, `ensureScratchProject`, `folderForThread`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/projects/Worktrees.test.ts` | packages/shared/src/git.test.ts ("isTemporaryWorktreeBranch") | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `apps/server/src/projects/Worktrees.ts` | packages/shared/src/git.ts (`WORKTREE_BRANCH_PREFIX`, `sanitizeBranchFragment`, `buildTemporaryWorktreeBranchName`, `flattenTemporaryWorktreeBranchName`, `isTemporaryWorktreeBranch`); apps/server/src/vcs/GitVcsDriverCore.ts (`createWorktree`, lines 3686 to 3800; `branchExists` and `resolveAvailableBranchName`, 1199 to 1236; the rename behind `renameBranch`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/shell/CommandReceipts.ts` | apps/server/src/orchestration-v2/CommandReceiptStore.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/shell/EventSink.ts` | apps/server/src/orchestration-v2/EventSink.ts (the publish lane in commitThenPublish, 253-276, and commitCommand, 615-675) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/shell/EventStore.ts` | apps/server/src/persistence/OrchestrationEventStore.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/shell/LiveStreamBudget.test.ts` | apps/server/src/orchestration-v2/LiveStreamBudget.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `apps/server/src/shell/LiveStreamBudget.ts` | apps/server/src/orchestration-v2/LiveStreamBudget.ts; apps/server/src/rpcInitialItems.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/shell/Settlement.ts` | apps/server/src/orchestration-v2/ThreadSettlementService.ts (isAutoSettlementCandidate, isSnoozed, threadHasQueuedTurnStart, resolveAutoSettlementAt and the sweep) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/shell/ShellCommands.ts` | apps/server/src/orchestration-v2/ProjectCommands.ts; the thread inbox branches of apps/server/src/orchestration-v2/Orchestrator.ts (dispatchThreadMutation, dispatchThreadVisit, thread.auto-settle) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/shell/ShellSnapshot.ts` | apps/server/src/orchestration-v2/ShellStream.ts (loadShellSnapshotParts, buildActiveShellSnapshot) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/shell/ShellStream.ts` | apps/server/src/orchestration-v2/ShellStream.ts (bufferShellLiveStream, coalesceShellApplicationEvents, skipUnchangedThreadShells, shellStreamItemFromThreadShell); the shell subscription in apps/server/src/ws.ts (955-1176, canReplayPersistedRange at 703, the limits at 549-553) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/threads/BranchNames.ts` | packages/provider-core/src/server/textGenerationPrompts.ts (`buildBranchNamePrompt`, `buildPromptFromMessage`, fragment mode); textGenerationUtils.ts (`limitSection`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/threads/ThreadLaunch.ts` | apps/server/src/orchestration-v2/ThreadLaunchService.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port, rebuilt around the same phases |
| `apps/server/src/threads/ThreadTitles.ts` | packages/provider-core/src/server/textGenerationPrompts.ts (`INITIAL_THREAD_TITLE_PROMPT`, `buildThreadTitlePrompt`); threadTitleContext.ts (`limitTitleMessage`); textGenerationUtils.ts (`sanitizeThreadTitle`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/server/src/workflows/WorkflowStop.ts` | apps/server/src/orchestration-v2/ThreadManagementService.ts (`stopWorkflow`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only |
| `apps/server/src/approvals/AskUser.ts` | packages/contracts/src/orchestrationV2.ts (the user-input question) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only |
| `apps/server/src/brain/conformance/fixtures/T3Import.ts` | apps/server/src/orchestration-v2/projection (`orchestration_v2_projection_turn_items` rows) | `fe27e8e3` | ideas only (reads t3code's item kinds; no source copied) |
| `packages/bridge/src/ClaudeUsage.ts` | apps/server/src/provider/claudeUsageLimits.ts (window ids, labels, `windowDurationMins`, the overage-included naming rule, the `monthly_spend` window) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/attachments/FitImage.ts` | apps/web/src/lib/imageCompression.ts (`fitImageToMaxEdge`, `createCanvas`, `encodeCanvas`, `fileNameForMimeType`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/attachments/Paste.ts` | apps/web/src/components/chat/ChatComposer.tsx (`onPaste`), by way of cairn-v1; the claim rule and 32 KiB fold are client-logic's ports at `fe27e8e3` (`shouldHandleAttachmentPaste`, `pastedTextDisposition`) | `c079503d` | port, by way of cairn-v1 |
| `apps/web/src/attachments/UploadQueue.ts` | apps/web/src/lib/attachmentUploadQueue.ts (`uploadBytes`, `runUpload`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/attachments/View.ts` | apps/web/src/components/chat/ChatComposer.tsx (lines 6760 to 6930, 7015 to 7090, 7285 to 7322); apps/web/src/components/ui/button.tsx (the `media-close`, `overlay` and `ghost` variants) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/composer/Card.ts` | t3code's composer surface, by way of the classic card | not stated | port, by way of Cairn's classic card |
| `apps/web/src/composer/Drafts.ts` | apps/web/src/composerDraftStore.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | shape only, no code |
| `apps/web/src/composer/Footer.ts` | apps/web/src/components/chat/ChatComposer.tsx (the footer, lines 5144 to 5330 and 7254 to 7330); ComposerPrimaryActions.tsx; CompactComposerControlsMenu.tsx; restingComposerControlsMeasurement.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/composer/PopoverClasses.ts` | apps/web/src/components/chat/{ChatComposer,ComposerSurface,ComposerPrimaryActions}.tsx and BranchToolbar.tsx (class strings, read from the live nightly's DOM) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | class strings copied |
| `apps/web/src/composer/Popovers.ts` | apps/web/src/components/chat/{ModelPickerContent,ProviderModelPicker}.tsx, TraitsPicker.tsx, the runtime-mode select, BranchToolbar.tsx; apps/web/src/components/chat/DraftHeroHeadline.tsx; apps/web/src/components/ui/combobox.tsx | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/composer/ProviderMark.ts` | apps/web/src/components/Icons.tsx (`ClaudeAI`, `OpenAI`); apps/web/src/components/chat/ProviderInstanceIcon.tsx | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (the marks' paths and view boxes) |
| `apps/web/src/composer/SoftwareKeyboard.ts` | apps/web/src/lib/softwareKeyboard.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/composer/TriggerMenu.ts` | apps/web/src/components/chat/ComposerCommandMenu.tsx | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/diff/Card.ts` | apps/web/src/components/chat/ChangedFilesTree.tsx (`ChangedFilesCard`'s props); apps/web/src/components/chat/DiffStatLabel.tsx | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/diff/CardView.ts` | apps/web/src/components/chat/ChangedFilesTree.tsx (`ChangedFilesCard`, `ChangedFilesTree`); apps/web/src/components/chat/DiffStatLabel.tsx | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/diff/PanelButton.ts` | apps/web/src/components/ui/button.tsx (buttonVariants) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/diff/ToggleView.ts` | apps/web/src/components/chat/ChatHeader.tsx (the right panel toggle) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/diff/View.ts` | apps/web/src/components/DiffPanel.tsx | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only ("in spirit only") |
| `apps/web/src/hero/ContextStrip.test.ts` | apps/web/src/components/BranchToolbar.logic.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `apps/web/src/hero/ContextStrip.ts` | apps/web/src/components/BranchToolbar.logic.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/hero/Headline.ts` | t3code's draft hero, by way of the classic headline | not stated | ideas only (the classic headline's port; nothing measured here) |
| `apps/web/src/rollup/ParentBanner.ts` | ChatView.tsx (`childInputBannerItem`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only ("the behaviour is t3code's") |
| `apps/web/src/card/Update.ts` | `ComposerPendingApprovalPanel.tsx`, `ComposerPendingUserInputPanel.tsx` | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only ("the behaviour is t3code's composer panels") |
| `apps/web/src/settings/ClientSettings.ts` | packages/contracts/src/settings.ts (ClientSettingsSchema, its defaults and the font size bounds) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/shell/Notifications.ts` | apps/web/src/threadNotifications.ts (`setNotificationBadge`); the attention rule in apps/web/src/components/ThreadNotificationCoordinator.tsx | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/shell/Visited.ts` | apps/web/src/uiStateStore.ts (`markThreadVisited`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only ("ported in idea") |
| `apps/web/src/styles.css` | apps/web/src/index.css, by way of spikes/2-foldkit/src/styles.css | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (tokens and utilities kept verbatim) |
| `apps/web/src/timeline/list/Place.ts` | apps/web/src/components/chat/timelineScrollTarget.ts (`isTimelineScrollTarget`) (#5566) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (the target check) |
| `apps/web/src/timeline/markdown/Block.ts` | packages/shared/src/markdownGithubAlerts.ts; packages/shared/src/markdownListIndentation.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only ("ports of intent") |
| `apps/web/src/timeline/markdown/Highlight.ts` | apps/web/src/lib/lruCache.ts and apps/web/src/components/ChatMarkdown.tsx (the cache sizes) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port in part |
| `apps/web/src/timeline/markdown/Markdown.ts` | apps/web/src/markdown-incremental.ts, by way of cairn-v1 | unchanged at fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92 | port, by way of cairn-v1 |
| `apps/web/src/timeline/RowContext.ts` | apps/web/src/components/chat/MessagesTimeline.tsx (by way of the classic row view) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `apps/web/src/timeline/Rows.ts` | apps/web/src/components/chat/MessagesTimeline.tsx:1616-1627 (`getItemType`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only ("as t3code's `getItemType` does") |
| `apps/web/src/timeline/RowView.ts` | `MessagesTimeline.tsx` and `WorkLog.tsx`, by way of the classic rows | not stated | port, by way of Cairn's classic rows |
| `apps/web/src/timeline/Time.ts` | apps/web/src/timestampFormat.ts:160 (`formatDayAwareTimestamp`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only ("follows", without its day awareness) |
| `apps/web/src/timeline/Update.ts` | apps/web/src/components/chat/timelineScrollAnchoring.ts (`rememberTimelinePosition`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only ("follows") |
| `apps/web/src/ui/Combobox.ts` | apps/web/src/components/ui/combobox.tsx | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (class strings) |
| `packages/client-logic/src/AttachmentFiles.test.ts` | apps/web/src/components/chat/composerAttachmentFiles.test.ts; apps/web/src/lib/attachmentUploadState.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/AttachmentFiles.ts` | apps/web/src/components/chat/composerAttachmentFiles.ts (`inferImageMimeTypeFromName`, `classifyComposerAttachmentFile`, `normalizeComposerImageFileMimeType`, `shouldHandleComposerAttachmentPaste`); apps/web/src/lib/attachmentUploadState.ts (`formatAttachmentUploadProgress`); apps/web/src/lib/imageCompression.ts (the fit-or-keep decision of `fitImageToMaxEdge`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port, by way of cairn-v1 apps/web/src/attachments.ts at 1a5cd4a |
| `packages/client-logic/src/ComposerLogic.test.ts` | apps/web/src/composer-logic.test.ts; packages/client-runtime/src/state/composerDispatch.test.ts; apps/web/src/components/chat/composerMenuHighlight.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ComposerLogic.ts` | apps/web/src/composer-logic.ts; packages/client-runtime/src/state/composerDispatch.ts; apps/web/src/components/chat/composerMenuHighlight.ts; the key half of composerFocusRedirect.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ComposerPromptHistory.test.ts` | apps/web/src/components/chat/composerPromptHistory.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ComposerPromptHistory.ts` | apps/web/src/components/chat/composerPromptHistory.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ComposerSubmission.test.ts` | apps/web/src/components/chat/composerSubmission.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ComposerSubmission.ts` | apps/web/src/components/chat/composerSubmission.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ComposerTrigger.test.ts` | packages/shared/src/composerTrigger.test.ts; the price cases of the later fix 1ee02417 (from the review's description) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ComposerTrigger.ts` | packages/shared/src/composerTrigger.ts; `isCurrencyAmountQuery` follows 1ee02417 ("fix(composer): typing a price no longer opens the skill menu (#21519)"), a port of the fix as described, not of its text | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ComposerTypingGuard.test.ts` | apps/web/src/components/chat/composerTypingGuard.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ComposerTypingGuard.ts` | apps/web/src/components/chat/composerTypingGuard.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/DiffTree.test.ts` | apps/web/src/lib/turnDiffTree.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (the tree cases) |
| `packages/client-logic/src/DiffTree.ts` | apps/web/src/lib/turnDiffTree.ts (`buildTurnDiffTree`, `summarizeTurnDiffStats`); apps/web/src/components/diffs/diffFileTree.logic.ts (the file status of `toGitStatus`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/FooterLayout.test.ts` | apps/web/src/components/composerFooterLayout.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/FooterLayout.ts` | apps/web/src/components/composerFooterLayout.ts; resolveContextStripLabelsCompact from apps/web/src/components/BranchToolbar.logic.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ImageSize.ts` | packages/client-runtime/src/imageAttachmentSize.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ImageSize.test.ts` | none: t3code has no test for imageAttachmentSize.ts | `fe27e8e3` | Cairn's cases judging the port in ImageSize.ts |
| `packages/client-logic/src/Keybindings.test.ts` | apps/web/src/keybindings.test.ts ("formatShortcutLabel" and the shortcut parsing cases) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/Keybindings.ts` | packages/shared/src/keybindings.ts (shortcut parsing and the defaults); apps/web/src/keybindings.ts (labels) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ModelSearch.test.ts` | packages/shared/src/searchRanking.test.ts; apps/web/src/components/chat/modelPickerSearch.test.ts; modelPickerKeys.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ModelSearch.ts` | packages/shared/src/searchRanking.ts; apps/web/src/components/chat/modelPickerSearch.ts; modelPickerKeys.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/PendingRequests.ts` | apps/web/src/components/chat/ChatComposer.tsx (the composer drawer's order) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only |
| `packages/client-logic/src/PendingUserInput.test.ts` | apps/web/src/pendingUserInput.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/PendingUserInput.ts` | apps/web/src/pendingUserInput.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/PresentThreadShell.ts` | packages/client-runtime/src/state/models.ts (presentThreadShell's unseen completion) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/RuntimeMode.ts` | apps/web/src/components/chat/runtimeModeConfig.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/RuntimeMode.test.ts` | none: t3code has no test for runtimeModeConfig.ts | `fe27e8e3` | Cairn's cases judging the port in RuntimeMode.ts |
| `packages/client-logic/src/ShellReducer.test.ts` | packages/client-runtime/src/state/shellReducer.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ShellReducer.ts` | packages/client-runtime/src/state/shellReducer.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/Sidebar.test.ts` | apps/web/src/components/Sidebar.logic.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/Sidebar.ts` | apps/web/src/components/Sidebar.logic.ts; the partition in apps/web/src/components/Sidebar.tsx (`partitionSidebarThreads`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/SlashCommandSearch.test.ts` | apps/web/src/components/chat/composerSlashCommandSearch.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/SlashCommandSearch.ts` | apps/web/src/components/chat/composerSlashCommandSearch.ts; the skill scoring of apps/web/src/providerSkillSearch.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/SubagentRollup.test.ts` | packages/client-runtime/src/state/threadShell.test.ts; apps/web/src/components/Sidebar.logic.test.ts ("sidebar thread lineage helpers") | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/SubagentRollup.ts` | packages/client-runtime/src/state/threadShell.ts (`isChildRunLive`, `subagentRequest`, `pendingSubagentRequestsByThread`, `childThreadInputsTitle`, the descendant walk in `childThreadInputsAtomFamily`); apps/web/src/components/Sidebar.logic.ts (`isSidebarSubagentThread`, `resolveSidebarRowThreadId`, `filterSidebarV2VisibleThreads`); apps/web/src/components/ChatView.tsx (`childInputBannerItem`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/SubagentRuntime.test.ts` | packages/client-runtime/src/state/subagentDisplay.test.ts; packages/client-runtime/src/state/subagentRuntime.test.ts ("leaves a plain subagent flat"); apps/web/src/components/chat/V2LifecycleRow.logic.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/SubagentRuntime.ts` | packages/client-runtime/src/state/subagentRuntime.ts; packages/client-runtime/src/state/subagentDisplay.ts; apps/web/src/components/chat/MessagesTimeline.tsx (`subagentGroupTiming`, the "Subagent of" divider's parent); the status words of apps/web/src/components/chat/V2LifecycleRow.tsx (`STATUS_VISUALS`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/TextPaste.test.ts` | packages/client-runtime/src/textPaste.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/TextPaste.ts` | packages/client-runtime/src/textPaste.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ThreadLineage.test.ts` | apps/web/src/components/chat/ThreadRelationshipsControl.test.tsx ("thread lineage window"); packages/client-runtime/src/state/threadRelationships.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (the window and ordering cases) |
| `packages/client-logic/src/ThreadLineage.ts` | packages/client-runtime/src/state/threadRelationships.ts (`deriveThreadRelationshipGraph`, `immediateThreadRelationships`, `orderWebThreadLineageRows`); apps/web/src/components/chat/ThreadRelationshipsControl.tsx (`resolveThreadLineageWindow`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ThreadSettled.test.ts` | packages/client-runtime/src/state/threadSnoozed.test.ts; apps/web/src/components/Sidebar.snooze.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ThreadSettled.ts` | packages/client-runtime/src/state/threadSettled.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ThreadSort.test.ts` | packages/client-runtime/src/state/threadSort.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ThreadSort.ts` | packages/client-runtime/src/state/threadSort.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ThreadState.test.ts` | apps/web/src/components/Sidebar.logic.test.ts (`resolveSidebarThreadStatus`); packages/client-runtime/src/state/threadShell.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ThreadState.ts` | apps/web/src/components/Sidebar.logic.ts (`resolveSidebarThreadStatus`, `resolveSidebarV2TopStatus`, `shouldShowSidebarV2Duration`); the row words in apps/web/src/components/Sidebar.tsx; packages/client-runtime/src/state/models.ts (`shellRuntime`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/TimelineEntries.ts` | apps/web/src/session-logic.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | ideas only (no t3code text copied) |
| `packages/client-logic/src/TimelineFolds.ts` | apps/web/src/components/chat/MessagesTimeline.logic.ts (`deriveTurnFolds`, `deriveTerminalAssistantMessageIds`, `computeMessageDurationStart`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/TimelineRows.test.ts` | apps/web/src/components/chat/MessagesTimeline.logic.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/TimelineRows.ts` | apps/web/src/components/chat/MessagesTimeline.logic.ts (`deriveMessagesTimelineRows`, `attachTrailingToolGroupsToAssistant`, `computeStableMessagesTimelineRows`, `isRowUnchanged`, `shouldCollapseUserMessage`, `resolveAssistantMessageCopyState`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/Time.test.ts` | apps/web/src/timestampFormat.test.ts; packages/shared/src/orchestrationTiming.test.ts ("formatDuration") | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/Time.ts` | apps/web/src/timestampFormat.ts; packages/shared/src/orchestrationTiming.ts (`formatDuration`); apps/web/src/components/Sidebar.logic.ts (`formatWorkingDurationLabel`); Sidebar.tsx (`compactSidebarTimeLabel`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/ToolSummary.test.ts` | packages/client-runtime/src/work-log/presentation.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/ToolSummary.ts` | packages/client-runtime/src/work-log/presentation.ts; packages/client-runtime/src/work-log/commandLabel.ts; packages/shared/src/toolActivity.ts (`formatReadToolLabel`); the label helpers of apps/web/src/components/chat/MessagesTimeline.logic.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/client-logic/src/WorkflowSteps.test.ts` | packages/client-runtime/src/state/subagentRuntime.test.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port (test cases) |
| `packages/client-logic/src/WorkflowSteps.ts` | packages/client-runtime/src/state/subagentRuntime.ts (`deriveWorkflowGroups`, `workflowMembersToRuntime`, `workflowOpeningHeadline`); apps/web/src/components/chat/ThreadLineageWorkflowRow.tsx (`phaseStatusLabel`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/protocol/src/Attachments.ts` | packages/contracts/src/{chatAttachment.ts, assets.ts}; packages/provider-core/src/server/attachmentPrompt.ts (`providerMessageTextWithAttachmentPaths`) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/protocol/src/Checkpoints.ts` | packages/contracts/src/checkpointDiff.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/protocol/src/Launch.ts` | packages/contracts/src/orchestrationV2.ts (ThreadLaunchWorkspaceStrategy, lines 514 to 531; ThreadLaunchInput and its result, line 3154) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/protocol/src/Policy.ts` | packages/contracts/src/providerPolicy.ts | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/protocol/src/ShellCommands.ts` | packages/contracts/src/{orchestrationV2.ts, orchestrationProject.ts} | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/protocol/src/Shell.ts` | packages/contracts/src/{orchestrationV2.ts (ThreadShell, ShellSnapshot, ShellStreamItem, SubscribeShellInput; `lineage`, lines 108 to 112), orchestrationProject.ts (ProjectShell)} | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port |
| `packages/protocol/src/Thread.ts` | apps/server/src/orchestration-v2/WireProjection.ts (the truncation marker and limits) | `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` | port in part |

### Files that name a t3code behaviour without a path or commit

These files' comments said a rule or shape is t3code's, without citing a file and commit. None of them carried the MIT notice.

- `apps/server/src/attachments/AttachmentStage.ts`: `providerMessageTextWithAttachmentPaths`.
- `apps/server/src/models/ModelSpecs.ts`: `orchestrator_capabilities`.
- `apps/server/src/projects/ProjectFaviconRoute.ts`: how t3code finds a favicon and caches it.
- `apps/server/src/threads/Threads.ts`: a message ending auto-settle and a snooze "as t3code does".
- `apps/web/src/Hooks.ts`: the hooks t3code's elements carry.
- `apps/web/src/attachments/Update.ts`: the pending-draft-work rule.
- `apps/web/src/card/Command.ts`: the pause after a single pick.
- `apps/web/src/card/Message.ts`: carrying typed words into the draft.
- `apps/web/src/composer/Command.ts`: the index route's draft URL.
- `apps/web/src/composer/Editor.ts`: the `(text, selection)` canonical form; `composerSubmissionIntentForKey` through client-logic.
- `apps/web/src/composer/Model.ts`: the send defaults.
- `apps/web/src/composer/Pointer.ts`: the `onMouseMove` highlight.
- `apps/web/src/composer/Subscription.ts`: composerFocusRedirect.ts (type-to-focus).
- `apps/web/src/composer/Update.ts`: `carryDisplacedCustomAnswerIntoPrompt`.
- `apps/web/src/shell/Model.ts`: the lineage window.
- `apps/web/src/shell/Rail.ts`: how t3code finds a favicon.
- `apps/web/src/shell/WorkPanel.ts`: the lineage panel, `ThreadRelationshipsControl.tsx`.
- `apps/web/src/timeline/SubagentItems.ts`: the "Subagent of" divider's place.
- `apps/web/src/ui/ClassNames.ts`: `cn` (as a contrast: no tailwind-merge).
- `packages/client-logic/src/EffectiveMode.ts`: the `RuntimeMode` order.
- `packages/protocol/src/Reach.ts`: `MAX_PAGE_BYTES`.
- `packages/protocol/src/Rpc.ts`: dotted RPC tags.
- `packages/protocol/src/Subagents.ts`: the lineage shape.
- `packages/bridge/src/ClaudeUsage.test.ts`: the `monthly_spend` window and `windowDurationMins` (the port is in ClaudeUsage.ts).

## elidickinson/pi-claude-bridge

- Repository: github.com/elidickinson/pi-claude-bridge at `874fa7c2678456336f23b64e784e2057e608d83e` (0.9.3).
- Licence: MIT.
- Copyright line as the headers give it: `Copyright (c) 2026 Eli Dickinson`.
- Notice text: from `LICENSE` at `874fa7c`.

```text
MIT License

Copyright (c) 2026 Eli Dickinson

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from pi-claude-bridge

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `packages/bridge/src/ClaudeConversation.ts` | src/index.ts `streamClaudeAgentSdk` (lines 1766-2212), with `deliverToolResults`, `buildMcpServers` and the orphaned-result path (lines 1035-1089, 1631-1721) | `874fa7c2678456336f23b64e784e2057e608d83e` | port, by way of cairn-v1 apps/server/src/claude/conversation.ts |
| `packages/bridge/src/ClaudeGuards.ts` | src/index.ts (lines 48-64), the CC_CHILD_ENV and CLAUDE_MD_EXCLUDES ideas | `874fa7c2678456336f23b64e784e2057e608d83e` | ideas only |
| `packages/bridge/src/ClaudeMcp.ts` | src/mcp-server.ts | `874fa7c2678456336f23b64e784e2057e608d83e` | port, by way of cairn-v1 apps/server/src/claude/mcp-server.ts |
| `packages/bridge/src/ClaudeModels.ts` | src/models.ts | `874fa7c2678456336f23b64e784e2057e608d83e` | port, by way of cairn-v1 apps/server/src/claude/models.ts |
| `packages/bridge/src/ClaudePrompt.ts` | src/index.ts (lines 399-472, 1612-1619 for `steerBlocks` and 1716-1721 for the continuation prompt) | `874fa7c2678456336f23b64e784e2057e608d83e` | port, by way of cairn-v1 apps/server/src/claude/prompt.ts |
| `packages/bridge/src/ClaudePromptStream.ts` | src/prompt-stream.ts | `874fa7c2678456336f23b64e784e2057e608d83e` | port |
| `packages/bridge/src/ClaudeSdk.ts` | src/mcp-server.ts (the MCP server handlers) | `874fa7c2678456336f23b64e784e2057e608d83e` | port (the MCP server only; notice as ClaudeMcp.ts) |
| `packages/bridge/src/ClaudeStream.ts` | src/index.ts (lines 1139-1610: processStreamEvent, processAssistantMessage, the drop helpers and consumeQuery's result handling); src/query-state.ts | `874fa7c2678456336f23b64e784e2057e608d83e` | port, by way of cairn-v1 apps/server/src/claude/{stream.ts, query-state.ts} |
| `packages/bridge/src/ClaudeSummary.ts` | src/index.ts (lines 543-666, `runIsolatedSummary`) | `874fa7c2678456336f23b64e784e2057e608d83e` | port, by way of cairn-v1 apps/server/src/claude/summary.ts |
| `packages/bridge/src/ClaudeTokens.ts` | src/usage.ts | `874fa7c2678456336f23b64e784e2057e608d83e` | port, by way of cairn-v1 apps/server/src/claude/tokens.ts |
| `packages/bridge/src/ClaudeTranscript.ts` | src/transcript.ts | `874fa7c2678456336f23b64e784e2057e608d83e` | port, by way of cairn-v1 apps/server/src/claude/transcript.ts |

## w-winter/dot314

- Repository: github.com/w-winter/dot314, `extensions/pi-claude-bridge/`, at `c157f4e6f9fda15b2d6698a12820e7118d19fbd7`. It is a fork of pi-claude-bridge.
- Licence: MIT.
- Copyright lines as the headers give them (the three always appear together):
  - `Copyright (c) 2026 Eli Dickinson`
  - `Copyright (c) 2026 Warren Winter`
  - `Copyright (c) 2026 Nico Bailon`
- Notice text: from `extensions/pi-claude-bridge/LICENSE` at `c157f4e`.

```text
MIT License

Copyright (c) 2026 Eli Dickinson
Copyright (c) 2026 Warren Winter
Copyright (c) 2026 Nico Bailon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from dot314

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `packages/bridge/src/ClaudeGuards.ts` | extensions/pi-claude-bridge/src/third-party-rejection.ts | `c157f4e6f9fda15b2d6698a12820e7118d19fbd7` | port |
| `packages/bridge/src/ClaudeProvider.ts` | extensions/pi-claude-bridge/src/native-provider.ts (the auth split) | `c157f4e6f9fda15b2d6698a12820e7118d19fbd7` | ideas only |
| `packages/bridge/src/ClaudeStamp.ts` | extensions/pi-claude-bridge/src/history-digest.ts (the coverage rules) | `c157f4e6f9fda15b2d6698a12820e7118d19fbd7` | ideas only |
| `packages/bridge/src/ClaudeToolResults.ts` | extensions/pi-claude-bridge/src/extract-tool-results.ts | `c157f4e6f9fda15b2d6698a12820e7118d19fbd7` | port, by way of cairn-v1 apps/server/src/claude/extract-tool-results.ts |

## HazAT/ultimate

- Repository: github.com/HazAT/ultimate at `8b26338680fc5bc970b68c281c4e9b03a09887c1` (some headers cite it as `8b263386`).
- Licence: MIT.
- Copyright line as the headers give it: `MIT License. Copyright (c) 2026 Daniel Griesser.` (two headers omit the final period; `SubagentTasks.ts` writes `Copyright (c) 2026 Daniel Griesser (Ultimate).`).
- Notice text: as the headers carried it in full; no local copy of the source's `LICENSE` was available to compare.

```text
MIT License

Copyright (c) 2026 Daniel Griesser

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from Ultimate

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/server/src/brain/CommitTrailer.ts` | extensions/coding-tools/server.ts (`hooks`, `prepareBash`) | `8b26338680fc5bc970b68c281c4e9b03a09887c1` | port |
| `apps/server/src/brain/Events.ts` | server/events.ts | `8b263386` | port in intent |
| `apps/server/src/models/ModelHealth.ts` | extensions/health/store.ts | `8b26338680fc5bc970b68c281c4e9b03a09887c1` | port |
| `apps/server/src/models/StreamGuard.ts` | server/tool-arguments.ts (`guardStream`, `guardToolArguments`) | `8b26338680fc5bc970b68c281c4e9b03a09887c1` | port (intent kept, code rewritten) |
| `apps/server/src/subagents/NeedsDecision.test.ts` | test/triage.test.ts | `8b26338680fc5bc970b68c281c4e9b03a09887c1` | port (test cases) |
| `apps/server/src/subagents/NeedsDecision.ts` | extensions/messages/triage.ts (`needsDecision`) | `8b26338680fc5bc970b68c281c4e9b03a09887c1` | port |
| `apps/server/src/subagents/SubagentTasks.ts` | extensions/subagents/server.ts | `8b263386` | port in intent |
| `apps/server/src/workspaces/ChildWorkspaces.ts` | extensions/workspaces/README.md (the workspaces rule) | `8b263386` | ideas only, no code |
| `apps/server/src/approvals/AskUser.ts` | Ultimate's "recommended" pick | not stated | ideas only |
| `apps/web/src/card/Update.ts` | Ultimate's undo bar (3 s) | not stated | ideas only |

## earendil-works/pi

- Repository: github.com/earendil-works/pi at `4a080252` (cited as `pi@4a080252`), including pi-ai's catalog data and pi-durable's examples.
- Licence: MIT.
- Copyright line as the headers give it: `MIT License. Copyright (c) 2025 Mario Zechner (pi).` The source's `LICENSE` reads `Copyright (c) 2025 Mario Zechner`.
- Notice text: from `LICENSE` at `4a080252`.

```text
MIT License

Copyright (c) 2025 Mario Zechner

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from pi

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/server/src/skills/ProjectContext.ts` | packages/coding-agent/src/core/resource-loader.ts (`loadProjectContextFiles`); system-prompt.ts (`renderProjectContext` and the `addendum` for `APPEND_SYSTEM.md`) | `pi@4a080252` | port |
| `apps/server/src/skills/SkillCatalog.ts` | packages/coding-agent/src/core/package-manager.ts (`findGitRepoRoot`, `collectAncestorAgentsSkillDirs`) | `pi@4a080252` | port |
| `apps/server/src/skills/SkillExpansionStage.ts` | packages/coding-agent/src/core/agent-session.ts (`_expandSkillCommand`) | `pi@4a080252` | port |
| `apps/server/src/subagents/SubagentTasks.ts` | packages/durable/test/examples/23-subagent-background.ts | `4a080252` | port in intent |
| `apps/server/src/models/ModelPrice.test.ts` | pi-ai 1.4.0's `providers/data/*.json` (catalog rows copied as test data) | pi-ai 1.4.0 | data copied |

## nicobailon/pi-subagents

- Repository: github.com/nicobailon/pi-subagents at `1a80e24`.
- Licence: MIT.
- Copyright line as the headers give it: `MIT License. Copyright (c) 2026 Nico Bailon`.
- Notice text: from the repository's `LICENSE` (the local clone does not hold `1a80e24`; its `LICENSE` names the same holder).

```text
MIT License

Copyright (c) 2026 Nico Bailon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from pi-subagents

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/server/src/workflows/recipes/council.workflow` | skills/council-mode/SKILL.md and references/pass-contracts.md (council mode) | `1a80e24` | port in intent; no text taken |
| `apps/server/src/workflows/WorkflowScript.ts` | docs/workflows.md (the `validate` action) | `1a80e24` | ideas only, no text taken |
| `apps/server/src/workflows/WorkflowBudget.ts` | `usageBudget` (no path stated) | not stated | port in intent; the code is Cairn's |

## hardbeat920/monocode

- Repository: github.com/hardbeat920/monocode (MonoCode) at `26465c620977f3951d0a532a0f7db32c3c179007` (some headers cite it as `26465c62`).
- Licence: MIT.
- Copyright lines as the headers give them: `Copyright (c) 2026 Nick` (`CodexUsage.ts`, `Layout.ts`), `MIT License. Copyright (c) 2026 Nick (MonoCode)` (`Place.ts`) and `MIT License. Copyright (c) 2026 hardbeat920 (MonoCode).` (`WorkflowDocs.ts`).
- Notice text: as the headers carried it in full; no local copy of the source's `LICENSE` was available to compare.

```text
MIT License

Copyright (c) 2026 Nick

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from MonoCode

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/server/src/usage/CodexUsage.ts` | src-tauri/src/pi_usage.rs | `26465c620977f3951d0a532a0f7db32c3c179007` | port |
| `apps/server/src/workflows/WorkflowDocs.ts` | src/features/orchestration/model/orchestrationState.ts (the dispatch ledger) | `26465c62` | ideas only |
| `apps/web/src/timeline/list/Layout.ts` | src/features/sessions/ui/useMeasuredHistory.ts | `26465c620977f3951d0a532a0f7db32c3c179007` | port ("after") |
| `apps/web/src/timeline/list/Place.ts` | src/features/sessions/ui/useReplyReflowAnchor.ts (the glyph bookmark) | `26465c620977f3951d0a532a0f7db32c3c179007` | port |
| `apps/web/src/tokens.css` | src/styles/index.css (the five-step selection ladder, the 120 and 160 ms durations) | `26465c62` | ideas and values only, no text |
| `apps/server/src/usage/CodexUsage.test.ts` | the shape MonoCode's parser and its test read | not stated | ideas only |
| `packages/client-logic/src/FoldTally.ts` | `workSummaryLine` | not stated | ideas only |

## foldkit/foldkit

- Repository: github.com/foldkit/foldkit, at `76fa0d1ee2a5f9d06333e83a1ee381eab0ed37d5` and at the published `@foldkit/ui` 0.169.0.
- Licence: MIT.
- Copyright line as the headers give it: `MIT License. Copyright (c) 2025 Devin Jameson`.
- Notice text: from `LICENSE` at `76fa0d1e`.

```text
MIT License

Copyright (c) 2025 Devin Jameson

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from Foldkit

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/web/src/timeline/list/Model.ts` | packages/ui/src/virtualList | `0.169.0` | replaces it; keeps its Model, Message and Mount split in outline |
| `apps/web/src/timeline/list/View.ts` | packages/ui/src/virtualList | `0.169.0` | replaces it; keeps its item attributes, keyed rows and scroller Mount |
| `apps/web/src/timeline/markdown/Ast.ts` | packages/markdown/src/ast/ast.ts | `76fa0d1ee2a5f9d06333e83a1ee381eab0ed37d5` | port, by way of cairn-v1 apps/web/src/markdown/ast.ts at 1a5cd4a |

## phosphor-icons/core

- Repository: github.com/phosphor-icons/core, at the published 2.1.1.
- Licence: MIT.
- Copyright line as the headers give it: `MIT License. Copyright (c) 2020 Phosphor Icons.`
- Notice text: as the header carried it in full; no local copy of the source's `LICENSE` was available to compare.

```text
MIT License

Copyright (c) 2020 Phosphor Icons

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from Phosphor

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/web/src/ui/Phosphor.ts` | `assets/regular/<icon>.svg` | the published 2.1.1 | icon paths, generated by tools/phosphor.ts |
| `tools/phosphor.ts` | `assets/regular/<icon>.svg` (the generator; it writes the notice into ui/Phosphor.ts as string data) | the published version it is run on | generator |

## anomalyco/opencode

- Repository: github.com/anomalyco/opencode at `743f6410f2e5002723fc5e893039ac49fbfe0de8`.
- Licence: MIT.
- Copyright line as the header gives it: `MIT, Copyright (c) 2025 opencode`.
- Notice text: from `LICENSE` at `743f6410`.

```text
MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from OpenCode

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/web/src/composer/ProviderMark.ts` | packages/console/app/src/asset/brand/opencode-logo-dark-square.svg | `743f6410f2e5002723fc5e893039ac49fbfe0de8` | the OpenCode mark, drawn in the ink |

## Ionic (Drifty Co.), through t3code

- Source: Ionic's keyboard assist, which t3code adapted in `apps/web/src/lib/softwareKeyboard.ts`; the header names no repository path or commit.
- Licence: MIT.
- Copyright line as the header gives it: `MIT, Copyright (c) 2015-present Drifty Co.`
- Notice text: the standard MIT text; neither the header nor a local copy gave Ionic's own `LICENSE`.

```text
MIT License

Copyright (c) 2015-present Drifty Co.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Files derived from Ionic

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/web/src/composer/SoftwareKeyboard.ts` | Ionic's keyboard assist (the visual-viewport heuristic, adapted by t3code) | not stated | port, by way of t3code apps/web/src/lib/softwareKeyboard.ts |

## Sources with no licence or used for ideas only

No text was taken from these sources, so no notice is carried.

### typeonce-dev/ai-automation, as adapted by humanlayer/fold (no licence)

- `tools/oxlint/automation/rules/no-ambient-nondeterminism.ts`: `no-ambient-nondeterminism` in github.com/typeonce-dev/ai-automation, rules/oxlint/src/rules/no-ambient-nondeterminism.ts at 0bca096fe6fe9878cd15303a623dd2cd85915ddd, as adapted by github.com/humanlayer/fold, tools/oxlint/automation/rules/no-ambient-nondeterminism.ts at 4bd8c58. That repository has no license; idea only, no text.
- `tools/oxlint/automation/rules/no-silent-error-swallow.ts`: `no-silent-error-swallow` in github.com/typeonce-dev/ai-automation, rules/oxlint/src/rules/no-silent-error-swallow.ts at 0bca096fe6fe9878cd15303a623dd2cd85915ddd, as adapted by github.com/humanlayer/fold, tools/oxlint/automation/rules/no-silent-error-swallow.ts at 4bd8c58. That repository has no license; idea only, no text.
- `tools/oxlint/automation/index.ts`: the rules of typeonce-dev/ai-automation as adapted by humanlayer/fold (rule ids match Fold's `automation/*` ids); idea only.

### humanlayer/humanlayer (Apache-2.0, ideas and names only)

- `tools/check.ts`: humanlayer/humanlayer scripts/run-silent.ts at f16f286: the shape only, rewritten for Node.
- `apps/web/src/tokens.css`: humanlayer/humanlayer at `f16f286` (Apache-2.0): the named surface set, names only.
- `packages/client-logic/src/FoldTally.ts`: HumanLayer's "Explored 7 items": the idea only; the words and order are Cairn's.

### Other references

- `apps/server/src/workflows/WorkflowScript.ts`: the `meta` rules follow Claude Code's workflow scripts (research 06 section 2.5); no repository or text.

## Cairn's own earlier work

These sources are Cairn's own code, so they need no notice. They are listed because the headers recorded them. Where cairn-v1 code itself carried third-party code, the third-party source's table above lists the Cairn file too.

### cairn-v1

cairn-v1 (`~/Developer/projects/cairn-v1`) at `1a5cd4a` (`1a5cd4a56e84bfb187940428d144b584d2e084b0`). Paths are relative to that repository.

| Cairn file | Source path | Source commit | Use |
| --- | --- | --- | --- |
| `apps/server/src/attachments/AttachmentStore.ts` | apps/server/src/Files.ts (`writeAtomic`) | `1a5cd4a` | the atomic writes |
| `apps/server/src/attachments/ImagePrepare.ts` | apps/server/src/Files.ts (`prepare` and the processor made once) | `1a5cd4a` | port |
| `apps/server/src/attachments/Sniff.ts` | apps/server/src/Files.ts (`sniff`) | `1a5cd4a` | port |
| `apps/server/src/brain/Arms.ts` | apps/server/src/Harnesses.ts (the env factory and `shellEnv`) | `1a5cd4a` | port |
| `apps/server/src/brain/Brain.ts` | apps/server/src/Harnesses.ts (open and close) | `1a5cd4a` | follows |
| `apps/server/src/brain/CodeMode.ts` | apps/server/src/Registry.ts (the `codemode` block) | `1a5cd4a` | port |
| `apps/server/src/brain/PiDurableHarness.ts` | apps/server/src/Harnesses.ts (the submit, watch and abort wrappers) | `1a5cd4a` | follows |
| `apps/server/src/brain/ThreadWire.ts` | apps/server/src/visible.ts (the document whitelist) | `1a5cd4a` | port in part |
| `apps/server/src/executor/ExecutorExtension.ts` | apps/server/src/ExecutorTools.ts (the five tool definitions, their descriptions and the discovery passthrough) | `1a5cd4a` | port |
| `apps/server/src/executor/ExecutorGrant.ts` | apps/server/src/Executor.ts (`connect` and `callback`; the row shape of v1's `executor_grant`) | `1a5cd4a` | port |
| `apps/server/src/executor/ExecutorLink.ts` | apps/server/src/Executor.ts (`makeConnection`, `call`, `lose`, `ping`, `check`, `connect`, `callback`, `CairnOAuthProvider`) | `1a5cd4a` | port |
| `apps/server/src/executor/ExecutorReply.ts` | apps/server/src/ExecutorTools.ts (`callOutcome`, `executeOutcome`, `plain`, `cut`, the INTERRUPTED and REFUSED texts); apps/server/src/Executor.ts (`structured`, `declineOutcome`) | `1a5cd4a` | port |
| `apps/server/src/executor/ExecutorScope.test.ts` | apps/server/test/executor-scope.test.ts | `1a5cd4a` | port (test cases) |
| `apps/server/src/executor/ExecutorScope.ts` | apps/server/src/ExecutorTools.ts (`canonicalPath`, `appOfPath`, `gitHubRefusal`, `callRefusal`, `filterSearch`, `filterDescribe`, `filterSkills`, `discoveryRefusal`, `executeRefusal`) | `1a5cd4a` | port |
| `apps/server/src/executor/ExecutorSweep.ts` | apps/server/src/Executor.ts (`sweep`, `sweepRow`, `retryLater`) | `1a5cd4a` | port |
| `apps/server/src/executor/ExecutorTools.test.ts` | apps/server/test/executor.test.ts | `1a5cd4a` | port in part |
| `apps/server/src/executor/FakeExecutor.ts` | apps/server/test/fake-executor.ts | `1a5cd4a` | port |
| `apps/server/src/executor/GatedCall.ts` | apps/server/src/ExecutorTools.ts (`run`: the texts and the status handling) | `1a5cd4a` | port |
| `apps/server/src/git/Git.ts` | apps/server/src/sandbox/Mirror.ts (`SAFE`) | `1a5cd4a` | drawn from |
| `apps/server/src/http/Guard.ts` | apps/server/src/Http.ts, line 54 (the Origin rule) | `1a5cd4a` | follows |
| `apps/server/src/http/Identity.ts` | apps/server/src/Gate.ts (decision rules) | `1a5cd4a` | follows |
| `apps/server/src/http/Static.ts` | apps/server/src/Http.ts (static routes and the Content-Security-Policy) | `1a5cd4a` | port |
| `apps/server/src/http/Tailscale.ts` | apps/server/src/Gate.ts (whois mechanics) | `1a5cd4a` | follows |
| `apps/server/src/models/CredentialStore.ts` | apps/server/src/providers.ts (the refused providers) | `1a5cd4a` | port in part |
| `apps/server/src/models/PiConfig.test.ts` | apps/server/test/pi-config.test.ts | `1a5cd4a` | port in part |
| `apps/server/src/models/PiConfig.ts` | apps/server/src/PiConfig.ts | `1a5cd4a` | port |
| `apps/server/src/models/PiModelSource.ts` | apps/server/src/Models.ts (the listing, pi's defaults, thinking clamps) | `1a5cd4a` | port in part |
| `apps/server/src/projects/FolderRules.ts` | apps/server/src/Projects.ts (`FolderRules`, `refusal`, `addRefusal`, `checkFolder`, `browseFolder`, lines 170 to 290) | `1a5cd4a` | port |
| `apps/server/src/projects/RepoIdentity.test.ts` | apps/server/test/projects.test.ts ("remote URLs", "choosing the remote", "reading a checkout") | `1a5cd4a` | port (test cases) |
| `apps/server/src/projects/RepoIdentity.ts` | apps/server/src/RepoIdentity.ts | `1a5cd4a` | port (itself ported from t3code) |
| `apps/server/src/push/Notifier.test.ts` | apps/server/test/push.test.ts (the retry and removal cases) | `1a5cd4a` | port in part |
| `apps/server/src/push/Notifier.ts` | apps/server/src/Push.ts (`make`: delivery, retries, the needs-sign-in push) | `1a5cd4a` | port |
| `apps/server/src/push/PushSubscriptions.ts` | apps/server/src/Push.ts (`isPushEndpoint` and the subscription statements) | `1a5cd4a` | port |
| `apps/server/src/push/TestPush.ts` | spikes/05-signin/send-push.ts | `1a5cd4a` | port in intent |
| `apps/server/src/push/Vapid.test.ts` | apps/server/test/push.test.ts | `1a5cd4a` | port in part |
| `apps/server/src/push/Vapid.ts` | apps/server/src/Push.ts (`loadVapid`) | `1a5cd4a` | port |
| `apps/server/src/push/WebPush.test.ts` | apps/server/test/webpush.test.ts (the receiver and the checks on headers and claims) | `1a5cd4a` | port in part |
| `apps/server/src/push/WebPush.ts` | apps/server/src/webpush.ts (itself spike 10's sender) | `1a5cd4a` | port |
| `apps/server/src/skills/ContextExtension.ts` | apps/server/src/PiContext.ts (`extension`: the context section) | `1a5cd4a` | port |
| `apps/server/src/skills/ProjectContext.ts` | apps/server/src/PiContext.ts (the checks before a context file is read) | `1a5cd4a` | port |
| `apps/server/src/skills/SkillCatalog.test.ts` | apps/server/test/skills.test.ts | `1a5cd4a` | port in part |
| `apps/server/src/skills/SkillCatalog.ts` | apps/server/src/Skills.ts | `1a5cd4a` | port |
| `apps/server/src/skills/SkillsExtension.ts` | apps/server/src/Skills.ts (`extension`: the skills section) | `1a5cd4a` | port |
| `apps/web/public/sw.js` | apps/web/public/sw.js (itself extended from spike 5's worker) | `1a5cd4a` | port |
| `apps/web/src/attachments/Paste.ts` | apps/web/src/mounts.ts (`ComposerInput`'s paste half) | `1a5cd4a` | port |
| `apps/web/src/composer/Editor.ts` | apps/web/src/mounts.ts (`ComposerInput`) | `1a5cd4a` | port in part |
| `apps/web/src/connection/Connection.ts` | apps/web/src/rpc.ts | `1a5cd4a` | port |
| `apps/web/src/connection/Outbox.ts` | apps/web/src/flags.ts and its outbox handling in update.ts | `1a5cd4a` | ported in idea |
| `apps/web/src/diff/View.ts` | apps/web/src/patch.ts (`parsePatch`, through client-logic) | `1a5cd4a` | port |
| `apps/web/src/load/StaleBuild.ts` | apps/web/src/build.ts | `1a5cd4a` | port |
| `apps/web/src/push/PushDevice.ts` | apps/web/src/push.ts | `1a5cd4a` | port |
| `apps/web/src/timeline/markdown/Ast.ts` | apps/web/src/markdown/ast.ts | `1a5cd4a` | port |
| `apps/web/src/timeline/markdown/Highlight.ts` | apps/web/src/markdown/highlight.ts | `1a5cd4a` | port |
| `apps/web/src/timeline/markdown/Markdown.ts` | apps/web/src/markdown/incremental.ts and parse.ts | `1a5cd4a` | port |
| `apps/web/src/timeline/markdown/View.ts` | apps/web/src/markdown/view.ts | `1a5cd4a` | port |
| `packages/client-logic/src/AttachmentFiles.ts` | apps/web/src/attachments.ts (`admitFiles`) | `1a5cd4a` | port |
| `packages/client-logic/src/DiffTree.ts` | apps/web/src/patch.ts (`parsePatch`) | `1a5cd4a` | port |
| `packages/protocol/src/Attachments.ts` | packages/protocol/src/attachment.ts (`attachmentText` and its parser) | `1a5cd4a` | port |
| `packages/protocol/src/Thread.ts` | packages/protocol/src/view.ts (the op and view schemas) | `1a5cd4a` | port in part |
| `packages/bridge/src/Claude.ts` | apps/server/src/Claude.ts; the ClaudeBridge class of apps/server/src/claude/conversation.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port in intent |
| `packages/bridge/src/ClaudeConversation.test.ts` | apps/server/test/{claude.test.ts, claude-resume.test.ts} | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port in intent |
| `packages/bridge/src/ClaudeConversation.ts` | apps/server/src/claude/conversation.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries pi-claude-bridge code |
| `packages/bridge/src/ClaudeGuards.ts` | apps/server/src/claude/{query-options.ts, prompt-safety.ts, abort.ts} | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port |
| `packages/bridge/src/ClaudeInstructions.test.ts` | apps/server/test/system-reminder.test.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port (test cases) |
| `packages/bridge/src/ClaudeInstructions.ts` | apps/server/src/claude/system-reminder.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port |
| `packages/bridge/src/ClaudeMcp.ts` | apps/server/src/claude/mcp-server.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries pi-claude-bridge code |
| `packages/bridge/src/ClaudeModels.ts` | apps/server/src/claude/models.ts; the effort mapping of apps/server/src/claude/summary.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries pi-claude-bridge code |
| `packages/bridge/src/ClaudePrompt.ts` | apps/server/src/claude/prompt.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries pi-claude-bridge code |
| `packages/bridge/src/ClaudeProvider.ts` | apps/server/src/Claude.ts `claudeProvider` (lines 60-90) | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port |
| `packages/bridge/src/ClaudeResume.ts` | native-resume.ts, native-fork.ts and rebuild.ts | `1a5cd4a` | replaces them; Cairn's own design |
| `packages/bridge/src/ClaudeScriptKit.ts` | apps/server/test/fake-claude.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port in intent |
| `packages/bridge/src/ClaudeSdk.ts` | apps/server/src/claude/probe.ts (the usage probe); apps/server/test/fake-claude.ts (`layerTest`, in intent) | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port |
| `packages/bridge/src/ClaudeStamp.ts` | apps/server/src/claude/session-map.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port |
| `packages/bridge/src/ClaudeStream.ts` | apps/server/src/claude/{stream.ts, query-state.ts} | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries pi-claude-bridge code |
| `packages/bridge/src/ClaudeSummary.ts` | apps/server/src/claude/summary.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries pi-claude-bridge code |
| `packages/bridge/src/ClaudeTokens.ts` | apps/server/src/claude/tokens.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries pi-claude-bridge code |
| `packages/bridge/src/ClaudeToolResults.ts` | apps/server/src/claude/extract-tool-results.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries dot314 code |
| `packages/bridge/src/ClaudeTranscript.ts` | apps/server/src/claude/transcript.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | carries pi-claude-bridge code |
| `packages/bridge/src/ClaudeUsage.test.ts` | apps/server/test/usage.test.ts | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port (test cases) |
| `packages/bridge/src/ClaudeUsage.ts` | apps/server/src/{ClaudeUsage.ts, Usage.ts} | `1a5cd4a56e84bfb187940428d144b584d2e084b0` | port |
| `images/stone/Dockerfile` | apps/cloud-sandbox/container/Dockerfile | not stated | port |

### Spikes in this repository

The spikes were removed from the tree; commit `62377fa` is the last that holds `spikes/`.

| Cairn file | Spike path |
| --- | --- |
| `ops/executor/apps/convex/index.ts` | spikes/5-stdio-bridges/executor-app/index.ts |
| `ops/executor/apps/convex/provider.ts` | spikes/5-stdio-bridges/executor-app/provider.ts |
| `ops/relay/hold.sh` | spikes/5-stdio-bridges/hold.ts |
| `ops/relay/run.sh` | spikes/5-stdio-bridges/bridges/run.sh |
| `ops/relay/warm.sh` | spikes/5-stdio-bridges/warm.sh |
| `apps/server/src/brain/Brain.ts` | spikes/3-workflows/brain.ts and spikes/4-approvals/brain.ts (the boot order) |
| `apps/web/src/styles.css` | spikes/2-foldkit/src/styles.css (the route t3code's index.css took) |

## Files the search matches that derive from nothing

A search of commit `3696375` for `MIT License`, `Copyright (c)`, `ported from`, `port of` or `github.com/` also matches these files, which take nothing from another repository:

- `AGENTS.md`: states the rule that a ported file names its source and carries the MIT notice.
- `docs/coding-standards.md`: shows the header format as an example.
- `packages/bridge/UPSTREAM.md`: the bridge's fuller account of its sources.
- `apps/server/src/smoke.test.ts`: "re-exported from" and "exported from" in comments about imports.
- `apps/server/src/brain/ScriptedHarness.ts`: "report of" in a comment.
- `apps/server/src/push/Presence.ts`: "report of" in a doc comment.
- `apps/web/src/connection/Reconnect.ts`: "report of" in a doc comment.
- `apps/web/src/page/thread/DiffPanel.ts`: "import of" in a comment.
- `apps/server/src/reach/Portals.ts`: `for (const port of candidates)` in code.
- `apps/server/src/git/Git.test.ts`: github.com URLs in test strings.
- `ops/wizards/phase-0.sh`: a github.com URL the wizard opens.
- `ops/wizards/phase-3.sh`: a github.com URL in a warning.
