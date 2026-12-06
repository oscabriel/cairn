import type { ConversationId, TaskId, Tx } from "@earendil-works/pi-durable";

import { Approvals } from "../brain/CairnDocs.ts";
import type { ApprovalRecord } from "../brain/CairnDocs.ts";
import { SubagentParentsDoc, SubagentsDoc } from "../brain/SubagentDocs.ts";
import { conversationOf } from "./Delivery.ts";

export const SPAWN_TOOL = "subagent_spawn";

export const isSpawnBrief = (record: ApprovalRecord): boolean =>
  record.kind === "brief" && record.tool === SPAWN_TOOL;

const RUNNABLE = ["pending", "running", "waiting", "sleeping"] as const;

const SCAN_PAGE = 256;

const SCAN_CEILING = 4096;

export interface BrainCount {
  readonly live: number;
  readonly idle: ReadonlyArray<string>;
}

export const listParent = async (tx: Tx, parent: ConversationId) => {
  const parents = await tx.doc(SubagentParentsDoc);
  const key = String(parent);

  if (parents.parents[key] !== true) {
    parents.parents[key] = true;
  }
};

const startsByParent = async (
  tx: Tx,
  kind: string,
  except: TaskId | null
): Promise<ReadonlyMap<string, number>> => {
  const found = new Map<string, number>();

  for (const status of RUNNABLE) {
    let cursor: Parameters<Tx["scanTasks"]>[2];
    let read = 0;

    do {
      // oxlint-disable-next-line no-await-in-loop
      const page = await tx.scanTasks({ kind, status }, SCAN_PAGE, cursor);

      for (const task of page.items) {
        if (task.id !== except) {
          const key = String(task.conversationId);

          found.set(key, (found.get(key) ?? 0) + 1);
        }
      }

      read += page.items.length;
      cursor = page.next;
    } while (cursor !== undefined && read < SCAN_CEILING);
  }

  return found;
};

export const countLive = async (
  tx: Tx,
  startKind: string,
  except: TaskId | null
): Promise<BrainCount> => {
  const starts = await startsByParent(tx, startKind, except);
  const parents = await tx.doc(SubagentParentsDoc);
  const idle: Array<string> = [];
  let live = [...starts.values()].reduce((sum, count) => sum + count, 0);

  for (const key of Object.keys(parents.parents)) {
    const conversation = conversationOf(Number(key));
    // oxlint-disable-next-line no-await-in-loop
    const registry = await tx.doc(SubagentsDoc, conversation);
    // oxlint-disable-next-line no-await-in-loop
    const ledger = await tx.doc(Approvals, conversation);

    const children = Object.values(registry.items).filter(
      (item) => item.status !== "settled"
    ).length;

    const proposed = Object.values(ledger.items).filter(
      (record) => isSpawnBrief(record) && record.status === "pending"
    ).length;

    live += children + proposed;

    if (children + proposed === 0 && !starts.has(key)) {
      idle.push(key);
    }
  }

  return { live, idle };
};

export const dropIdle = async (
  tx: Tx,
  count: BrainCount,
  keep: ConversationId
) => {
  const dropped = new Set(count.idle.filter((key) => key !== String(keep)));

  if (dropped.size === 0) {
    return;
  }

  const parents = await tx.doc(SubagentParentsDoc);

  parents.parents = Object.fromEntries(
    Object.entries(parents.parents).filter(([key]) => !dropped.has(key))
  );
};
