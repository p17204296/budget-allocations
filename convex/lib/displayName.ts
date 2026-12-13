import { ConvexError } from "convex/values";

export function normalizeDisplayName(name: string) {
  const value = name.trim();
  if (value.length > 80 || /[\u0000-\u001f\u007f]/u.test(value)) throw new ConvexError("Use up to 80 characters on one line.");
  return value;
}
