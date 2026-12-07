// How a slot's agent, model and effort compare (amendment 75, D52).
//
// Team-file strings reach every consumer untrimmed (amendment 58): an author's stray
// space or capital is the author's text and is kept on save. Wherever a slot value is
// compared - the validator against host facts, the host facts against an agent's
// model source, the launch flags against their table, the MCP server's lookups - it is
// compared through this one helper, so the four cannot drift apart. An agent id is
// trimmed and case-folded, because Orca's agent ids are lower case; a model and an
// effort are trimmed only, because a model id's case can be meaningful to its CLI.
//
// Browser-safe: this module imports nothing.

/** The three slot fields that name something on the host. */
export type SlotField = "agent" | "model" | "effort";

/**
 * The value a slot field is compared by: trimmed, and lower case for `agent`. A value
 * that is not a string, or is only whitespace, is no choice at all and answers
 * `undefined`.
 */
export function slotValue(field: SlotField, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  return field === "agent" ? trimmed.toLowerCase() : trimmed;
}

/** Whether `list` holds `value` once both sides are compared as `field` values. */
export function slotListed(field: SlotField, list: readonly string[], value: string): boolean {
  const wanted = slotValue(field, value);
  return wanted !== undefined && list.some((each) => slotValue(field, each) === wanted);
}

/**
 * The key a team-file **name** is compared by: trimmed and case-folded (amendment 58).
 *
 * A member name and a `fallbacks.i.for` entry are not slots, so `slotValue` is the wrong
 * helper for them: it folds only `agent`, and a member's name keeps its author's case on
 * save. The rule they do share with `agent` is trim and case-fold, and it is stated once
 * here rather than at each call site, which is what amendment 75 asks of every comparison
 * the plugin makes.
 */
export function nameKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed.toLowerCase();
}

/** Whether `list` holds `name` once both sides are compared as team-file names. */
export function nameListed(list: readonly string[], name: string): boolean {
  const wanted = nameKey(name);
  return wanted !== undefined && list.some((each) => nameKey(each) === wanted);
}
