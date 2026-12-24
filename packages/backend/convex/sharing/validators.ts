import { v } from "convex/values";

/* Chat audience (David, Topic 4, Dec 24, 2026). An absent field on a thread
   reads as "private", so every chat written before this field existed keeps
   its current meaning. */
export const threadAudienceValidator = v.union(
  v.literal("private"),
  v.literal("selected"),
  v.literal("team"),
  v.literal("workspace"),
);

export const adminReadActionValidator = v.union(v.literal("open"), v.literal("read"));
