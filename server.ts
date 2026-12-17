// sys0's server keeps the user's layout: workstreams, their sessions, Focus
// and manual order (layout.ts). One document in the plugin's key-value
// storage, so it follows the user across windows and devices. Each change is
// one operation applied here, one at a time, then broadcast on the "layout"
// channel so every open sidebar redraws.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { LAYOUT_CHANNEL, applyOp, parseLayout, type LayoutDoc, type LayoutOp } from "./layout.ts";

const KEY = "layout";

const id = z.string().min(1).max(200);
const focusKey = z.string().regex(/^(ws|t):.+$/) as unknown as z.ZodType<`ws:${string}` | `t:${string}`>;
const opSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("createWorkstream"), id, projectId: id, name: z.string().min(1).max(120), threadIds: z.array(id).max(500).optional() }),
  z.object({ op: z.literal("renameWorkstream"), id, name: z.string().min(1).max(120) }),
  z.object({ op: z.literal("deleteWorkstream"), id }),
  z.object({ op: z.literal("moveWorkstream"), id, before: id.nullable() }),
  z.object({ op: z.literal("assign"), threadId: id, workstreamId: id.nullable(), before: id.nullable().optional() }),
  z.object({ op: z.literal("focusAdd"), key: focusKey, before: focusKey.nullable().optional() }),
  z.object({ op: z.literal("focusRemove"), key: focusKey }),
]);

const docSchema = z.custom<LayoutDoc>((value) => typeof value === "object" && value !== null);

export const rpcContract = defineRpcContract({
  get: { input: z.null(), output: docSchema },
  apply: { input: z.object({ ops: z.array(opSchema).min(1).max(100) }), output: docSchema },
  /** Archives every session in a workstream (sub-agents go with them), then the workstream. */
  archiveWorkstream: {
    input: z.object({ id, threadIds: z.array(id).max(2000) }),
    output: z.object({
      doc: docSchema,
      archived: z.number(),
      failed: z.number(),
    }),
  },
});

export default function plugin(bb: BbPluginApi) {
  // Writes run one after another, so two windows never overwrite each other.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <R>(task: () => Promise<R>): Promise<R> => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };
  const load = async () => parseLayout(await bb.storage.kv.get(KEY));
  const commit = async (ops: readonly LayoutOp[]) => {
    const before = await load();
    const after = ops.reduce(applyOp, before);
    if (after !== before) {
      await bb.storage.kv.set(KEY, after);
      bb.realtime.publish(LAYOUT_CHANNEL, after);
    }
    return after;
  };

  bb.rpc.register(rpcContract, {
    async get() {
      return load();
    },
    async apply({ ops }) {
      return serial(() => commit(ops as LayoutOp[]));
    },
    async archiveWorkstream({ id: workstreamId, threadIds }) {
      return serial(async () => {
        let archived = 0;
        let failed = 0;
        for (const threadId of threadIds) {
          try {
            await bb.sdk.threads.archive({ threadId });
            archived += 1;
          } catch {
            failed += 1;
          }
        }
        // Keep the workstream live when nothing could be archived.
        const doc =
          archived === 0 && threadIds.length > 0
            ? await load()
            : await commit([{ op: "archiveWorkstream", id: workstreamId, at: Date.now() }]);
        return { doc, archived, failed };
      });
    },
  });
}
