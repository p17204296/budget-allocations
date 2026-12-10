import { v } from "convex/values";

export const feedbackPage = v.union(
  v.literal("overview"),
  v.literal("whatif"),
  v.literal("allocations"),
  v.literal("accounts"),
  v.literal("income"),
  v.literal("settings"),
  v.literal("admin"),
  v.literal("fund"),
);
