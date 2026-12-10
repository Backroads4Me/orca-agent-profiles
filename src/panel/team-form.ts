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

/** What a control is: a one-line box, a multi-line box, or a switch. */
export type FieldKind = "text" | "multiline" | "switch";


export type TeamField = {
  /** The field's path in the document, which is what an edit is kept under. */
  path: string;
  /** The label on the control, naming the field and, for a member, its place in the file. */
  label: string;
  kind: FieldKind;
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

const TEAM_FIELDS: readonly (readonly [string, string, FieldKind])[] = [
  ["team.name", "Team name", "text"],
  ["team.description", "Team description", "multiline"],
  ["lead.name", "Lead name", "text"],
  ["lead.bot", "Lead bot", "text"],
  ["lead.agent", "Lead agent", "text"],
  ["lead.model", "Lead model", "text"],
  ["lead.instructions", "Lead instructions", "multiline"],
];

const MEMBER_FIELDS: readonly (readonly [string, string, FieldKind])[] = [
  ["name", "name", "text"],
  ["whenToUse", "when to use", "text"],
  ["notFor", "not for", "text"],
  ["agent", "agent", "text"],
  ["model", "model", "text"],
  ["effort", "effort", "text"],
  ["instructions", "instructions", "multiline"],
  ["writes", "writes", "switch"],
  ["enabled", "enabled", "switch"],
];

/**
 * Every field of one document, in the order the panel draws them: the team's, then
 * the lead's, then each member's, members in the file's own order and numbered from 1.
 */
export function fieldsFor(document: Record<string, unknown>): readonly TeamField[] {
  const team = isRecord(document["team"]) ? document["team"] : {};
  const lead = isRecord(document["lead"]) ? document["lead"] : {};
  const fields: TeamField[] = TEAM_FIELDS.map(([path, label, kind]) => {
    const holder = path.startsWith("lead.") ? lead : team;
    const key = path.slice(path.indexOf(".") + 1);
    return { path, label, kind, read: () => textAt(holder, key) };
  });
  memberList(document).forEach((member, index) => {
    for (const [key, suffix, kind] of MEMBER_FIELDS) {
      fields.push({
        path: `members.${String(index)}.${key}`,
        label: `Member ${String(index + 1)} ${suffix}`,
        kind,
        // A switch the file says nothing about is on: the schema's answer to an absent
        // `enabled` or `writes` is the same one the roster above shows.
        read: () => (kind === "switch" ? member[key] !== false : textAt(member, key)),
      });
    }
  });
  return fields;
}
