// The fields the panel offers for a team file's own text, as data: one entry per
// editable field, naming its path in the document, the label on its control, and
// how its value is read.
//
// This module holds no drawing and no state. The panel maps over `sectionsFor`, so
// a control and the path it edits cannot be written down twice and disagree. The paths are
// the document's own (`team.name`, `members.0.model`). The form numbers members
// from 1 in the document's own order, which is the order it draws them in.
//
// The file is the source of every value. A key the file does not carry reads as
// absent, and no default is invented here: the panel shows the empty value, and
// the schema keeps deciding what an absent field means. A module that filled in
// defaults would hand a later save bytes nobody wrote. This file is in the
// panel's bundle, so it imports no schema and no validator.
//
// `applyEdit` puts one edited value into a parsed document where its field's path says it
// belongs, through `setField` in `src/shared/proposal.ts`, so the panel's Save and the command
// line's write verbs cannot drift apart on what clearing a field means, or on `enabled`. That
// module's schema import is a type, so no validator comes into this bundle with it.
//
// `changesFor` is the panel's list of changes: the draft the controls edit, set against the
// file's own parse.

import { setField } from "../shared/proposal.ts";

/** What a control is: a one-line box, a multi-line box, or a switch. */
export type FieldKind = "text" | "multiline" | "switch";


export type TeamField = {
  /** The field's path in the document. */
  path: string;
  /** The label on the control, naming the field and, for a member, its place in the file. */
  label: string;
  kind: FieldKind;
  /** Whether the schema lets this key be absent, which is what decides what an empty
   * value means: an optional field cleared loses its key, as `setField` rules. */
  optional: boolean;
  /** The value as the file holds it. Absent, null, and a value of another type all read as absent. */
  read: (document: Record<string, unknown>) => unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textAt = (holder: Record<string, unknown>, key: string): string => {
  const value = holder[key];
  return typeof value === "string" ? value : "";
};

/** The file's member list, which may be absent or hold entries that are not objects. */
function memberList(document: Record<string, unknown>): readonly Record<string, unknown>[] {
  const members = document["members"];
  if (!Array.isArray(members)) return [];
  return members.map((entry) => (isRecord(entry) ? entry : {}));
}

/** One block of the form: the heading a person reads and the fields under it. */
export type FieldSection = {
  /** The words over the block: "Team", "Lead", or one member's own name as the file spells it. */
  heading: string;
  /** The block's fields, in the order the panel draws them. */
  fields: readonly TeamField[];
};

/** The team's own fields: the document path, the label, the control, and whether the schema lets
 * the key be absent. `description` is the one it does, so clearing it takes the key out. */
const TEAM_FIELDS: readonly (readonly [string, string, FieldKind, boolean])[] = [
  ["team.name", "Team name", "text", false],
  ["team.description", "Team description", "multiline", true],
];

/** The lead's fields, named the same way. Its `model` and `instructions` are the ones the schema
 * leaves out when the file has nothing to say about them. */
const LEAD_FIELDS: readonly (readonly [string, string, FieldKind, boolean])[] = [
  ["lead.name", "Lead name", "text", false],
  ["lead.bot", "Lead bot", "text", false],
  ["lead.agent", "Lead agent", "text", false],
  ["lead.model", "Lead model", "text", true],
  ["lead.instructions", "Lead instructions", "multiline", true],
];

/** The member fields, named the same way, in the order a person reads one member. A member
 * cannot be written without its name, its whenToUse, its agent and its writes; the rest the
 * schema leaves out when the file has nothing to say. What a member is for and what it is not
 * for are sentences, so both are boxes a person writes several lines into. */
const MEMBER_FIELDS: readonly (readonly [string, string, FieldKind, boolean])[] = [
  ["name", "name", "text", false],
  ["whenToUse", "when to use", "multiline", false],
  ["notFor", "not for", "multiline", true],
  ["agent", "agent", "text", false],
  ["model", "model", "text", true],
  ["effort", "effort", "text", true],
  ["instructions", "instructions", "multiline", true],
  ["writes", "writes", "switch", false],
  ["enabled", "enabled", "switch", false],
];

/** The fields of one object the document holds, each read out of that object. */
function fieldsOf(
  holder: Record<string, unknown>,
  entries: readonly (readonly [string, string, FieldKind, boolean])[],
): TeamField[] {
  return entries.map(([path, label, kind, optional]) => {
    const key = path.slice(path.indexOf(".") + 1);
    return { path, label, kind, optional, read: () => textAt(holder, key) };
  });
}

/**
 * Every field of one document, gathered into the blocks the panel draws: the team's, the lead's,
 * then one per member, the members in the file's own order and numbered from 1. A member's block
 * is headed by that member's own name, which is what keeps one member's fields read as one
 * block; a member the file leaves unnamed is headed by its place in the file.
 */
export function sectionsFor(document: Record<string, unknown>): readonly FieldSection[] {
  const team = isRecord(document["team"]) ? document["team"] : {};
  const lead = isRecord(document["lead"]) ? document["lead"] : {};
  const sections: FieldSection[] = [
    { heading: "Team", fields: fieldsOf(team, TEAM_FIELDS) },
    { heading: "Lead", fields: fieldsOf(lead, LEAD_FIELDS) },
  ];
  memberList(document).forEach((member, index) => {
    const name = textAt(member, "name");
    const fields: TeamField[] = MEMBER_FIELDS.map(([key, suffix, kind, optional]) => ({
      path: `members.${String(index)}.${key}`,
      label: `Member ${String(index + 1)} ${suffix}`,
      kind,
      optional,
      // A switch the file says nothing about is on: that is the schema's answer to an
      // absent `enabled` or `writes`, and the form shows the member as it holds it.
      read: () => (kind === "switch" ? member[key] !== false : textAt(member, key)),
    }));
    sections.push({ heading: name === "" ? `Member ${String(index + 1)}` : name, fields });
  });
  return sections;
}

/**
 * Every field of one document, in the order the panel draws them: the team's, then the lead's,
 * then each member's, members in the file's own order and numbered from 1. This is `sectionsFor`
 * laid out flat.
 */
export function fieldsFor(document: Record<string, unknown>): readonly TeamField[] {
  return sectionsFor(document).flatMap((section) => [...section.fields]);
}

/**
 * The object one field's path names inside the document, or nothing when the file holds
 * no such object. A path the file cannot answer is left alone rather than built: an
 * invented container would be a key nobody declared, and the shape rules would refuse
 * the file for it.
 */
function holderFor(document: Record<string, unknown>, path: string): Record<string, unknown> | null {
  const parts = path.split(".");
  const [root, middle] = parts;
  if (root === "members") {
    if (parts.length !== 3) return null;
    const at = Number(middle);
    const members = document["members"];
    if (!Number.isInteger(at) || at < 0 || !Array.isArray(members)) return null;
    const member = members[at];
    return isRecord(member) ? member : null;
  }
  if ((root === "team" || root === "lead") && parts.length === 2) {
    const holder = document[root];
    return isRecord(holder) ? holder : null;
  }
  return null;
}

/**
 * Put one edited value into a parsed document, in place.
 *
 * The document is the file's own text, parsed, so every key the form draws no control for
 * and every value too long for a control is already where the file put it; this moves only
 * the field the person touched. `setField` decides what the value means: an optional field
 * cleared loses its key rather than holding `""`, and `enabled` follows the one rule the
 * command line's `member enable|disable` follows, so the two surfaces cannot drift apart
 * on it. A path whose holder the file does not hold changes nothing, because there is
 * nothing there to change.
 */
export function applyEdit(document: Record<string, unknown>, field: TeamField, value: string | boolean): void {
  const holder = holderFor(document, field.path);
  if (holder === null) return;
  const key = field.path.slice(field.path.lastIndexOf(".") + 1);
  setField(holder, key, value, field.optional ? [] : [key]);
}

/** One difference between the draft and the file: what changed, and the value it now holds. */
export type Change = { label: string; value: string };

/** A value as a person reads it in the list of changes: a switch by its word, and an emptied
 * field by the fact that its key will be gone. */
function describeValue(value: string | boolean): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  return value === "" ? "(cleared)" : value;
}

/**
 * What the draft holds that the file does not: every field whose value differs, plus the members
 * added and removed. `origin` says which member of the file each member of the draft is, or
 * `null` for one added, so a member is compared with itself however the list was reordered by
 * adds and removes. A value typed and then put back is no change.
 */
export function changesFor(
  file: Record<string, unknown>,
  draft: Record<string, unknown>,
  origin: readonly (number | null)[],
): Change[] {
  const before = sectionsFor(file);
  const after = sectionsFor(draft);
  const changes: Change[] = [];
  const compare = (was: FieldSection | undefined, now: FieldSection): void => {
    now.fields.forEach((field, at) => {
      const value = field.read(draft);
      if (was?.fields[at]?.read(file) !== value) changes.push({ label: field.label, value: describeValue(value as string | boolean) });
    });
  };
  compare(before[0], after[0] as FieldSection);
  compare(before[1], after[1] as FieldSection);
  const kept = new Set<number>();
  after.slice(2).forEach((section, index) => {
    const was = origin[index] ?? null;
    if (was === null) {
      changes.push({ label: section.heading, value: "added" });
      return;
    }
    kept.add(was);
    compare(before[2 + was], section);
  });
  before.slice(2).forEach((section, index) => {
    if (!kept.has(index)) changes.push({ label: section.heading, value: "removed" });
  });
  return changes;
}
