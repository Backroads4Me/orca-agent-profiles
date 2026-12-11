// What the viewer prints for one field of the open team file.
//
// The rule this module exists to hold: a field of the file is drawn as the file declares
// it, and there are exactly three things a file can do with a key. It carries a value, in
// which case the page prints that value; it carries nothing, in which case the page says
// the file says it is blank; or it never mentions the key, in which case the page says the
// file does not say. The last two are different facts and the page keeps them apart, the
// same way `validateTeam` does: the shipped preset carries `agent: ""` on purpose (amendment 5), and
// reporting that as a key nobody wrote would describe a file the person never wrote.
//
// A fourth rendering belongs to the schema and not to the file. Where a key is optional
// because the schema decides its meaning - `enabled`, `selection`, `dispatchSkill`,
// `defaults.projectMode` - the field is printed with that decision named and labelled as
// the default, taken from `src/shared/defaults.ts`. Silence is never turned into a value
// on its own: that is the mutation that read a lead's silence about `dispatchSkill` as a
// person's `false`, and it is why an absent `selection` may not print `auto` bare.
//
// A value the schema would refuse - a `folders` that is a string, a `writes` that is a
// number - prints the file's own bytes rather than a guess about them. The validator's
// line under the entry is what calls it unusable; this line only reports what is there.
//
// Nothing here reads a file, a directory or a host: the entry passed in is the object
// `decodeTeam` already decoded from the document Orca handed the frame, and every default
// comes from one constant. Browser-safe: it imports `defaults.ts` and nothing else.
import {
  DISPATCH_SKILL_DEFAULT,
  MEMBER_ENABLED_DEFAULT,
  MEMBER_PINNED_DEFAULT,
  NOT_SAID,
  PROJECT_MODE_DEFAULT,
  SELECTION_DEFAULT,
  defaultedText,
} from "../shared/defaults.ts";
/**
 * What the page says for a key the file never mentions, and the sentence for a key whose meaning
 * the schema decides. Both live in `defaults.ts` beside the constants they describe, so the panel,
 * the viewer and the CLI cannot say the same silence three different ways; they are named here
 * because this module is where a reader looks for how a field is printed.
 */
export { NOT_SAID } from "../shared/defaults.ts";

/** What the page says for a key the file mentions and fills with nothing. */
export const FILE_SAYS_BLANK = "the file says it is blank";

/** How one field's value is read out of the entry's own object. */
export type FieldKind = "text" | "paths" | "fallback" | "boolean";

/** One declared field of one entry of the file, and how to print it. */
export type FieldSpec = {
  /** The key exactly as `memberSchema` or `leadSchema` spells it. */
  key: string;
  /** The `dt` a person reads beside the value. */
  label: string;
  kind: FieldKind;
  /** The words a boolean prints, when `true` and `false` do not read as the field's own meaning. */
  words?: { on: string; off: string };
  /**
   * The entry holding the key, when the schema nests it: `defaults.projectMode` lives under
   * `defaults`, and a missing `defaults` is the same silence as a missing `projectMode`.
   */
  parent?: string;
  /**
   * What the schema decides for this field when the file does not say, in the words this
   * surface prints. Built from one constant in `defaults.ts` by `defaulted` below; a field
   * with no default prints `NOT_SAID` when the key is absent.
   */
  defaultText?: string;
};

/** The one sentence a defaulted field prints when the file is silent about it. */
const defaulted = defaultedText;

/** The entry that holds a field's key: the entry itself, or the object its `parent` names. */
function holder(entry: Record<string, unknown>, spec: FieldSpec): Record<string, unknown> {
  if (spec.parent === undefined) return entry;
  const parent = entry[spec.parent];
  return parent !== null && typeof parent === "object" && !Array.isArray(parent)
    ? (parent as Record<string, unknown>)
    : {};
}

/** A value the schema would refuse, printed as the file holds it. */
function asBytes(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

/** The file's own text for one value, or the sentence for a value that holds nothing. */
function textValue(value: unknown): string {
  if (typeof value === "string") return value.trim() === "" ? FILE_SAYS_BLANK : value;
  return asBytes(value);
}

/** The four sub-keys `memberFallbackSchema` declares, in the order the schema lists them. */
export const FALLBACK_KEYS = ["agent", "model", "effort", "when"] as const;

function fallbackValue(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return asBytes(value);
  const object = value as Record<string, unknown>;
  return FALLBACK_KEYS.map((key) => `${key} ${key in object ? textValue(object[key]) : NOT_SAID}`).join("; ");
}

function booleanValue(value: unknown, words: { on: string; off: string } | undefined): string {
  if (typeof value !== "boolean") return asBytes(value);
  if (words === undefined) return String(value);
  return value ? words.on : words.off;
}

function pathsValue(value: unknown): string {
  if (!Array.isArray(value)) return asBytes(value);
  if (value.length === 0) return FILE_SAYS_BLANK;
  if (value.some((each) => typeof each !== "string")) return asBytes(value);
  return (value as string[]).join(", ");
}

/** The team's own two declared fields, printed above the lead by the same renderer. */
export const TEAM_FIELDS: readonly FieldSpec[] = [
  { key: "name", label: "Name", kind: "text" },
  { key: "description", label: "Description", kind: "text" },
];

/**
 * What the file says about one field of one entry. `entry` is the decoded object, so the
 * key's presence is the file's own fact and `in` is the only test that gets it right.
 */
export function declaredText(entry: Record<string, unknown>, spec: FieldSpec): string {
  const holder_ = holder(entry, spec);
  if (!(spec.key in holder_)) return spec.defaultText ?? NOT_SAID;
  const value = holder_[spec.key];
  if (spec.kind === "boolean") return booleanValue(value, spec.words);
  if (spec.kind === "paths") return pathsValue(value);
  if (spec.kind === "fallback") return fallbackValue(value);
  return textValue(value);
}

/** The profile's declared fields, in the brief's order, as the row prints them. */
export const PROFILE_FIELDS: readonly FieldSpec[] = [
  { key: "whenToUse", label: "When to use", kind: "text" },
  { key: "notFor", label: "Not for", kind: "text" },
  { key: "agent", label: "Agent", kind: "text" },
  { key: "model", label: "Model", kind: "text" },
  { key: "effort", label: "Effort", kind: "text" },
  { key: "instructions", label: "Instructions", kind: "text" },
  { key: "writes", label: "Writes", kind: "boolean" },
  { key: "folders", label: "Folders", kind: "paths" },
  { key: "selection", label: "Selectable", kind: "text", defaultText: defaulted(SELECTION_DEFAULT) },
  { key: "fallback", label: "Fallback", kind: "fallback" },
  { key: "pinned", label: "Pinned", kind: "boolean", words: { on: "pinned", off: "not pinned" }, defaultText: defaulted(MEMBER_PINNED_DEFAULT) },
  { key: "enabled", label: "Enabled", kind: "boolean", words: { on: "enabled", off: "disabled" }, defaultText: defaulted(MEMBER_ENABLED_DEFAULT) },
  { key: "icon", label: "Icon", kind: "text" },
  { key: "color", label: "Color", kind: "text" },
];

/** The lead's declared fields. It has no `whenToUse`: a lead is never chosen by itself. */
export const LEAD_FIELDS: readonly FieldSpec[] = [
  { key: "bot", label: "Bot", kind: "text" },
  { key: "agent", label: "Agent", kind: "text" },
  { key: "instructions", label: "Instructions", kind: "text" },
  { key: "dispatchSkill", label: "Dispatch skill", kind: "boolean", words: { on: "enabled", off: "disabled" }, defaultText: defaulted(DISPATCH_SKILL_DEFAULT) },
  { key: "projectMode", label: "Project mode", kind: "text", parent: "defaults", defaultText: defaulted(PROJECT_MODE_DEFAULT) },
  { key: "icon", label: "Icon", kind: "text" },
  { key: "color", label: "Color", kind: "text" },
];
