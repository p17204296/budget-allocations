import { v, type Infer } from "convex/values";

export const workspace = v.union(
  v.object({ kind: v.literal("budget") }),
  v.object({ kind: v.literal("fund"), fundId: v.id("funds") }),
);

export type Workspace = Infer<typeof workspace>;
