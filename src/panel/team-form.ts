// The fields the panel offers for a team file's own text, as data: one entry per
// editable field, naming its path in the document, the label on its control, and
// how its value is read.
//
// This module holds no drawing and no state. The panel maps over `fieldsFor`, so
// a control and the path it edits cannot be written down twice and disagree, and
// a later save can take the edited paths and values as they stand. The paths are
// the document's own (`team.name`, `members.0.model`), not the roster's: the
// screen numbers members from 1 in the file's order, which is not the order the
// roster sorts them into.
//
// The file is the source of every value. A key the file does not carry reads as
// absent, and no default is invented here: the panel shows the empty value, and
// the schema keeps deciding what an absent field means. A module that filled in
// defaults would hand a later save bytes nobody wrote. This file is in the
// panel's bundle, so it imports no schema and no validator.
//
// `applyEdit` puts one held value where its field's path says it belongs, through
// `setField` in `src/shared/proposal.ts`, so the panel's Save and the command line's
// write verbs cannot drift apart on what clearing a field means, or on `enabled`. That
// module's schema import is a type, so no validator comes into this bundle with it.

import { setField } from "../shared/proposal.ts";

/** What a control is: a one-line box, a multi-line box, or a switch. */
export type FieldKind = "text" | "multiline" | "switch";


export type TeamField = {
  /** The field's path in the document, which is what an edit is kept under. */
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

/** The team's and the lead's fields: the document path, the label, the control, and
 * whether the schema lets the key be absent. `description`, the lead's `model` and its
 * `instructions` are the ones it does, so clearing one takes the key out. */
const TEAM_FIELDS: readonly (readonly [string, string, FieldKind, boolean])[] = [
  ["team.name", "Team name", "text", false],
  ["team.description", "Team description", "multiline", true],
  ["lead.name", "Lead name", "text", false],
  ["lead.bot", "Lead bot", "text", false],
  ["lead.agent", "Lead agent", "text", false],
  ["lead.model", "Lead model", "text", true],
  ["lead.instructions", "Lead instructions", "multiline", true],
];

/** The member fields, named the same way. A member cannot be written without its name,
 * its whenToUse, its agent and its writes; the rest the schema leaves out when the file
 * has nothing to say. */
const MEMBER_FIELDS: readonly (readonly [string, string, FieldKind, boolean])[] = [
  ["name", "name", "text", false],
  ["whenToUse", "when to use", "text", false],
  ["notFor", "not for", "text", true],
  ["agent", "agent", "text", false],
  ["model", "model", "text", true],
  ["effort", "effort", "text", true],
  ["instructions", "instructions", "multiline", true],
  ["writes", "writes", "switch", false],
  ["enabled", "enabled", "switch", false],
];

/**
 * Every field of one document, in the order the panel draws them: the team's, then
 * the lead's, then each member's, members in the file's own order and numbered from 1.
 */
export function fieldsFor(document: Record<string, unknown>): readonly TeamField[] {
  const team = isRecord(document["team"]) ? document["team"] : {};
  const lead = isRecord(document["lead"]) ? document["lead"] : {};
  const fields: TeamField[] = TEAM_FIELDS.map(([path, label, kind, optional]) => {
    const holder = path.startsWith("lead.") ? lead : team;
    const key = path.slice(path.indexOf(".") + 1);
    return { path, label, kind, optional, read: () => textAt(holder, key) };
  });
  memberList(document).forEach((member, index) => {
    for (const [key, suffix, kind, optional] of MEMBER_FIELDS) {
      fields.push({
        path: `members.${String(index)}.${key}`,
        label: `Member ${String(index + 1)} ${suffix}`,
        kind,
        optional,
        // A switch the file says nothing about is on: that is the schema's answer to an
        // absent `enabled` or `writes`, and the roster above counts members by it too.
        read: () => (kind === "switch" ? member[key] !== false : textAt(member, key)),
      });
    }
  });
  return fields;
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
 * Put one held edit into a parsed document, in place.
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
