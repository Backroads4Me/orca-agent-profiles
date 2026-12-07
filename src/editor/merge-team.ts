// Merging a team another writer changed with the edits still in the editor's tab.
//
// Members have no `id` field (amendment 44), so a name is the only identity a member has and
// the only key a merge can align two versions of the array on. Aligning by array position is
// what loses an edit: an agent that rotates or sorts `members` on disk while a field is being
// typed would move the in-progress edit onto whoever happened to land in that slot.
//
// The rule at every level is the same three-way one: a field the editor changed against the
// content both sides started from wins, and a field the editor left alone takes the disk's
// value. Where the disk no longer holds the member an edit was typed into, the edit cannot
// land anywhere, so it is reported in `dropped` rather than applied to a stranger or lost in
// silence.
//
// Browser-safe: it imports no runtime code.

import type { Member, TeamFile } from "../shared/schema.ts";
import { nameKey } from "../shared/slots.ts";

/** The merged team, and the names of members whose in-progress edit had nowhere to land. */
export type TeamMerge = { team: TeamFile; dropped: string[] };

/** Everything a team holds besides the member array, merged field by field. */
const TEAM_FIELDS = ["schemaVersion", "team", "preset", "lead", "fallbacks"] as const;

/** A team seen as the JSON object it was parsed from, so fields can be copied and deleted. */
type Fields = Record<string, unknown>;

/** Key order cannot decide whether two values agree, so both sides are compared canonically. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Fields;
  const entries = Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`);
  return `{${entries.join(",")}}`;
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

/**
 * Members are matched by name, trimmed and case-folded through the one name helper
 * (amendment 75), which is the comparison the schema's unique-name rule makes. A blank name
 * has no key, so it is carried through as the disk wrote it rather than merged with another
 * blank-named member.
 */
function indexByName(members: readonly Member[]): Map<string, Member> {
  const index = new Map<string, Member>();
  for (const member of members) {
    const key = nameKey(member.name);
    if (key !== undefined && !index.has(key)) index.set(key, member);
  }
  return index;
}

/**
 * Members held under a name that yields no key. Nothing can be aligned on a blank name, so
 * they are handled apart from the keyed members rather than dropped for want of a key.
 */
function unnamedMembers(members: readonly Member[]): Member[] {
  return members.filter((member) => nameKey(member.name) === undefined);
}

function fieldsOf(...members: readonly (Member | undefined)[]): string[] {
  const fields = new Set<string>();
  for (const member of members) if (member) for (const field of Object.keys(member)) fields.add(field);
  return [...fields];
}

/** Every field but `name` agrees, which is what makes a new name a rename and not a new member. */
function sameExceptName(before: Member | undefined, after: Member): boolean {
  const left = (before ?? {}) as Fields;
  const right = after as Fields;
  for (const field of fieldsOf(before, after)) {
    if (field === "name") continue;
    if (!sameValue(left[field], right[field])) return false;
  }
  return true;
}

/**
 * A member the editor renamed, keyed by the base name it replaced. The pairing is claimed only
 * when exactly one removed member still matches on every other field, so an addition is never
 * mistaken for a rename and a rename is never guessed at between two candidates.
 */
function findRenames(base: Map<string, Member>, mine: Map<string, Member>, mineUnnamed: readonly Member[]): Map<string, Member> {
  const renames = new Map<string, Member>();
  const removed = [...base.keys()].filter((key) => !mine.has(key));
  const claimed = new Set<string>();
  for (const [key, member] of mine) {
    if (base.has(key)) continue;
    const candidates = removed.filter((old) => !claimed.has(old) && sameExceptName(base.get(old), member));
    const from = candidates.length === 1 ? candidates[0] : undefined;
    if (from === undefined) continue;
    claimed.add(from);
    renames.set(from, member);
  }
  // A rename to a blank name leaves no key behind, so the member the tab holds is matched to
  // the one it left the same way any other rename is: one removed member, identical but for
  // the name. Two alike candidates leave it an addition rather than a guess.
  for (const member of mineUnnamed) {
    const candidates = removed.filter((old) => !claimed.has(old) && sameExceptName(base.get(old), member));
    const from = candidates.length === 1 ? candidates[0] : undefined;
    if (from === undefined) continue;
    claimed.add(from);
    renames.set(from, member);
  }
  return renames;
}

/** One member, aligned by name: the disk's copy with the fields the editor changed laid over it. */
function mergeMember(base: Member | undefined, disk: Member, mine: Member): Member {
  const merged: Fields = { ...disk };
  const before = (base ?? {}) as Fields;
  const from = mine as Fields;
  for (const field of fieldsOf(base, disk, mine)) {
    if (sameValue(from[field], before[field])) continue;
    if (field in mine) merged[field] = from[field];
    else delete merged[field];
  }
  return merged as Member;
}

/** One field outside the member array: mine while it differs from the shared base, else the disk's. */
function mergeTeamField(field: string, base: Fields, outside: Fields, mine: Fields): void {
  if (sameValue(mine[field], base[field])) {
    if (!(field in outside)) delete outside[field];
    return;
  }
  if (field in mine) outside[field] = mine[field];
  else delete outside[field];
}

/**
 * Combine the disk's team with the editor's unsaved edits.
 *
 * `base` is the content both sides started from, `outside` is what the file holds now, and
 * `mine` is what the tab holds. The result keeps the disk's member order: the file is the
 * shared artifact and the editor is one of its writers.
 */
export function mergeTeam(base: TeamFile, outside: TeamFile, mine: TeamFile): TeamMerge {
  const baseIndex = indexByName(base.members);
  const outsideIndex = indexByName(outside.members);
  const mineIndex = indexByName(mine.members);
  const unnamed = unnamedMembers(mine.members);
  const renames = findRenames(baseIndex, mineIndex, unnamed);
  const deleted = new Set([...baseIndex.keys()].filter((key) => !mineIndex.has(key) && !renames.has(key)));

  // A member the editor renamed into, emitted at its base member's position rather than as an
  // addition, so one rename never produces two members.
  const renamedTo = new Set<string>();
  for (const member of renames.values()) {
    const key = nameKey(member.name);
    if (key !== undefined) renamedTo.add(key);
  }

  const dropped: string[] = [];
  const members: Member[] = [];
  const resolved = new Set<string>();

  for (const disk of outside.members) {
    const key = nameKey(disk.name);
    if (key === undefined) {
      members.push(disk);
      continue;
    }
    if (deleted.has(key)) {
      resolved.add(key);
      continue;
    }
    const edited = mineIndex.get(key);
    if (edited) {
      resolved.add(key);
      members.push(mergeMember(baseIndex.get(key), disk, edited));
      continue;
    }
    const renamed = renames.get(key);
    if (renamed) {
      resolved.add(key);
      members.push(mergeMember(baseIndex.get(key), disk, renamed));
      continue;
    }
    members.push(disk);
  }

  for (const [key, member] of mineIndex) {
    if (baseIndex.has(key) || outsideIndex.has(key) || renamedTo.has(key)) continue;
    members.push(member);
  }
  // A member whose name has no key aligns with nothing, so it is carried as the tab wrote it
  // rather than dropped for want of a key to file it under. A blank name is a structure
  // problem the person can see and fix, not a reason to lose the member and its work.
  const claimedAsRename = new Set(renames.values());
  for (const member of unnamed) {
    if (claimedAsRename.has(member)) continue;
    members.push(member);
  }

  // A member the editor was editing, or renamed, that the disk no longer holds under either
  // name. The name is the identity, so the edit follows nothing: say so rather than lose it.
  for (const [key, member] of baseIndex) {
    if (resolved.has(key)) continue;
    if (!mineIndex.has(key) && !renames.has(key)) continue;
    dropped.push(member.name);
  }

  const fields: Fields = { ...outside };
  const baseFields = base as Fields;
  const mineFields = mine as Fields;
  for (const field of TEAM_FIELDS) mergeTeamField(field, baseFields, fields, mineFields);

  return { team: { ...fields, members } as TeamFile, dropped };
}
