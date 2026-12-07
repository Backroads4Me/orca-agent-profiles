// Merging a team another writer changed with the edits still in the editor's tab.
//
// Members have no `id` field (amendment 44), so a name is the only identity a member has and
// the only key a merge can align two versions of the array on. Aligning by array position is
// what loses an edit: an agent that rotates or sorts `members` on disk while a field is being
// typed would move the in-progress edit onto whoever happened to land in that slot.
//
// Identity is keyed by name and indexed within each name, so a name shared by two members is
// two entries to align rather than one entry and a loser. The three versions are lined up
// through two injective maps, `baseToOutside` and `baseToMine`: every member of every input
// takes part in exactly one role, and the accounting the caller can read back (`audit`) says
// which. Where members under one name cannot be paired without guessing, and where the tab is
// removing a member the file has changed, the merge refuses: it returns the tab's own team,
// names the conflict, and writes nothing. Guessing is what loses a member quietly.
//
// The rule at every level is the same three-way one: a field the editor changed against the
// content both sides started from wins, and a field the editor left alone takes the disk's
// value. Where the disk no longer holds a member the editor changed, that member is named in
// `dropped` rather than applied to a stranger or lost in silence.
//
// The model, the case table and the refusal rule are the Consultant's ruling recorded as D54 in
// `docs/decisions.md`, `dispatch:ctx_c679e10abf11`.
//
// Browser-safe: it imports no runtime code.

import type { Member, TeamFile } from "../shared/schema.ts";
import { nameKey } from "../shared/slots.ts";

/** Why the merge refused, and whom it is about. */
export type MergeConflict = {
  /** `ambiguous-identity` cannot say which member is which; `delete-modify` would delete a change. */
  kind: "ambiguous-identity" | "delete-modify";
  /** The name key the merge could not resolve. */
  key: string;
  /** The member names the conflict is about, as the team spells them. */
  /** The member names the conflict is about, as the team spells them. */
  names: string[];
  /**
   * What the file's copy of the disputed name holds, field by field, or `undefined` when the
   * file has no copy of it. A person told to restore what the file said has to be able to see
   * what it said without opening another editor.
   */
  fileCopy?: string;
  /** The line the editor shows. */
  message: string;
};

/**
 * The merged team, the members whose in-progress edit had nowhere to land, and the reasons the
 * merge refused to produce a team at all. When `conflicts` is not empty, `team` is `mine`.
 */
export type TeamMerge = { team: TeamFile; dropped: string[]; conflicts: MergeConflict[] };

/** What became of every input member, so conservation can be asserted rather than trusted. */
export type MergeAudit = {
  /** Three-way members emitted as a merge of all three. */
  merged: number;
  /** Base members the tab removed and the disk left alone. */
  tabDeleted: number;
  /** Base members neither the tab nor the disk holds any more. */
  mutualDeleted: number;
  /** Base members the file no longer holds, whether or not the tab was still working on them. */
  diskDeleted: number;
  /** Base members the file removed while the tab left them untouched. */
  diskDeletedUnchanged: number;
  /** Disk members with no base member, emitted as the disk wrote them. */
  diskAdditions: number;
  /** Tab members with no base member, appended after the disk's list. */
  tabAdditions: number;
  /** Disk additions that a tab addition matched exactly, so only one was written. */
  identicalAdditions: number;
  /** Members emitted verbatim from the disk because only the disk touched their name. */
  diskBucketMembers: number;
  /** Members emitted verbatim from the tab because only the tab touched their name. */
  tabBucketMembers: number;
  /** Base members inside a bucket one side owns outright, and so outside the partition. */
  /** Base members inside a bucket one side owns outright, and so outside the partition. */
  bucketBaseMembers: number;
  /**
   * How the base lined up with the file and with the tab, as `[base, other]` pairs. They are
   * published so the classification of a loss can be recomputed from the outside: which base
   * member the merge had to name is then a fact about the pairing and the values, not about the
   * branch that counted it, and a loss silently filed as a clean deletion cannot pass.
   */
  baseToOutside: readonly (readonly [number, number])[];
  baseToMine: readonly (readonly [number, number])[];
  /** The names one side owns outright, whose base members sit outside the partition. */
  ownedBucketKeys: readonly string[];
};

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
 * Whether two members say the same thing, field by field, however their fields happen to be
 * ordered. Published so the editor can count what a discard would change using the same notion of
 * "the same member" the merge itself uses, rather than a second one that can drift from it.
 */
export function sameMemberValue(left: unknown, right: unknown): boolean {
  return sameValue(left, right);
}

/** Two versions of one name's bucket agree only member for member, in the order each holds. */
function sameSequence(left: readonly Member[], right: readonly Member[]): boolean {
  return left.length === right.length && left.every((member, index) => sameValue(member, right[index]));
}

/**
 * The key a member is aligned on: trimmed and case-folded through the one name helper
 * (amendment 75), which is the comparison the schema's unique-name rule makes. A blank, a run
 * of spaces and a non-string name all share the empty bucket, so they are aligned by index
 * like any other name rather than handled apart from it.
 */
function keyOf(member: Member): string {
  return nameKey(member.name) ?? "";
}

/** How a member is named to the person: its text name, or the fact that it has none. */
function droppedLabel(member: Member): string {
  return typeof member.name === "string" && member.name.trim() !== "" ? member.name : "(unnamed member)";
}

/**
 * Pair two equal-length lists by place. Called only when the tab has emptied a name, where the
 * file's order is the only order left to go by: the pairing is a guess about identity, and the
 * delete-versus-modify rule is what makes a wrong guess refuse instead of lose.
 */
function pairPositional(leftIndexes: readonly number[], rightIndexes: readonly number[]): [number, number][] | undefined {
  if (leftIndexes.length !== rightIndexes.length) return undefined;
  return leftIndexes.map((bi, position) => [bi, rightIndexes[position] as number]);
}


/** The indexes of `members` under each key, in the order the team holds them. */
function bucketize(members: readonly Member[]): Map<string, number[]> {
  const buckets = new Map<string, number[]>();
  members.forEach((member, index) => {
    const key = keyOf(member);
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [index]);
    else bucket.push(index);
  });
  return buckets;
}

function at(members: readonly Member[], indexes: readonly number[]): Member[] {
  return indexes.map((index) => members[index] as Member);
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
 * Pair two versions of one name's bucket. Identical members pair first, so a team that holds
 * the same member twice has its copies matched before anything is guessed at; a lone remainder
 * on each side is the same member; and two or more left across both sides is a question the
 * merge cannot answer unless one side never touched that name at all.
 */
function pairBucket(
  left: readonly Member[],
  right: readonly Member[],
  leftIndexes: readonly number[],
  rightIndexes: readonly number[],
  loneRemainder: boolean,
): { leftToRight: Map<number, number>; rightToLeft: Map<number, number>; unresolved: boolean } {
  const leftToRight = new Map<number, number>();
  const rightToLeft = new Map<number, number>();
  const claim = (li: number, ri: number): void => {
    leftToRight.set(li, ri);
    rightToLeft.set(ri, li);
  };

  const freeRight = new Set(rightIndexes);
  const remLeft: number[] = [];
  for (const li of leftIndexes) {
    const match = rightIndexes.find((ri) => freeRight.has(ri) && sameValue(left[li] as Member, right[ri] as Member));
    if (match === undefined) remLeft.push(li);
    else {
      freeRight.delete(match);
      claim(li, match);
    }
  }
  const remRight = rightIndexes.filter((ri) => freeRight.has(ri));

  if (loneRemainder && remLeft.length === 1 && remRight.length === 1) {
    claim(remLeft[0] as number, remRight[0] as number);
    return { leftToRight, rightToLeft, unresolved: false };
  }
  const crowded =
    (remLeft.length >= 2 && remRight.length >= 1) ||
    (leftIndexes.length >= 2 && remLeft.length >= 1 && remRight.length >= 2);
  return { leftToRight, rightToLeft, unresolved: crowded };
}

/**
 * Pair the base with the tab across every name, which is where a rename is recognised. A member
 * that agrees with a base member on every field but its name is that member renamed, but only
 * when neither side can be paired with anything else: two candidates for one member, or one
 * candidate claimed by two members, is left unpaired rather than guessed at. Copies the tab
 * duplicated are the exception, because byte-identical members are interchangeable.
 */
function pairRenames(
  base: readonly Member[],
  mine: readonly Member[],
  baseRemainders: readonly number[],
  mineRemainders: readonly number[],
): Map<number, number> {
  const candidatesFor = new Map<number, number[]>();
  for (const bi of baseRemainders) {
    // A member that still sits under its own name was not renamed, so it is never a rename
    // candidate: pairing it here would hand that name to a different base member and leave the
    // one who kept it with nothing. Same-name members line up by their own pass instead.
    const key = keyOf(base[bi] as Member);
    const candidates = mineRemainders.filter(
      (mi) => keyOf(mine[mi] as Member) !== key && sameExceptName(base[bi], mine[mi] as Member),
    );
    if (candidates.length > 0) candidatesFor.set(bi, candidates);
  }
  const claimedBy = new Map<number, number[]>();
  for (const [bi, candidates] of candidatesFor) {
    for (const mi of candidates) {
      const claimants = claimedBy.get(mi);
      if (claimants === undefined) claimedBy.set(mi, [bi]);
      else claimants.push(bi);
    }
  }

  const baseToMine = new Map<number, number>();
  const taken = new Set<number>();
  for (const [bi, candidates] of candidatesFor) {
    // Several members can be the one this member became only when they are interchangeable,
    // which is what the tab duplicating a renamed member produces; otherwise it is a guess.
    if (candidates.some((each) => !sameValue(mine[each], mine[candidates[0] as number]))) continue;
    const mi = candidates[0] as number;
    if (taken.has(mi)) continue;
    const claimants = claimedBy.get(mi);
    if (claimants === undefined || claimants.length !== 1 || claimants[0] !== bi) continue;
    if (baseToMine.has(bi)) continue;
    baseToMine.set(bi, mi);
    taken.add(mi);
  }
  return baseToMine;
}

/**
 * Combine the disk's team with the editor's unsaved edits, and say what could not be merged.
 *
 * `base` is the content both sides started from, `outside` is what the file holds now, and
 * `mine` is what the tab holds. The result keeps the disk's member order: the file is the
 * shared artifact and the editor is one of its writers.
 */
export function mergeTeam(base: TeamFile, outside: TeamFile, mine: TeamFile): TeamMerge {
  return mergeTeamWithAudit(base, outside, mine).merge;
}

/** `mergeTeam`, plus the accounting the conservation tests read. */
export function mergeTeamWithAudit(
  base: TeamFile,
  outside: TeamFile,
  mine: TeamFile,
): { merge: TeamMerge; audit: MergeAudit } {
  const B = base.members;
  const O = outside.members;
  const M = mine.members;
  const baseBuckets = bucketize(B);
  const outsideBuckets = bucketize(O);
  const mineBuckets = bucketize(M);

  const audit: MergeAudit = {
    merged: 0,
    tabDeleted: 0,
    mutualDeleted: 0,
    diskDeleted: 0,
    diskDeletedUnchanged: 0,
    diskAdditions: 0,
    tabAdditions: 0,
    identicalAdditions: 0,
    diskBucketMembers: 0,
    tabBucketMembers: 0,
    bucketBaseMembers: 0,
    baseToOutside: [],
    baseToMine: [],
    ownedBucketKeys: [],
  };

  // Stage 1 and 2: line the base up with the file.
  const baseToOutside = new Map<number, number>();
  const outsideToBase = new Map<number, number>();
  const diskOwnsBucket = new Set<string>();
  const conflicts: MergeConflict[] = [];
  /** Names already refused as unpairable: their members are not also reported as deletions. */
  const ambiguousKeys = new Set<string>();
  /** Names already refused as a deletion against a file change: one refusal per name says it. */
  const disagreedKeys = new Set<string>();
  /** One refusal per name is enough to say, whichever pass found it. */
  const refuseAmbiguous = (key: string, baseSide: readonly Member[], otherSide: readonly Member[]): void => {
    if (ambiguousKeys.has(key)) return;
    ambiguousKeys.add(key);
    conflicts.push(ambiguousIdentity(key, baseSide, otherSide));
  };

  for (const [key, baseIndexes] of baseBuckets) {
    const outsideIndexes = outsideBuckets.get(key) ?? [];
    const paired = pairBucket(B, O, baseIndexes, outsideIndexes, true);
    for (const [bi, oi] of paired.leftToRight) {
      baseToOutside.set(bi, oi);
      outsideToBase.set(oi, bi);
    }
    if (!paired.unresolved) continue;
    // The file rearranged or rewrote several members under one name. Only one side can own
    // that name, and it is whichever the tab never touched.
    const untouchedByTab = sameSequence(at(M, mineBuckets.get(key) ?? []), at(B, baseIndexes));
    if (untouchedByTab) {
      diskOwnsBucket.add(key);
      continue;
    }
    // When the tab has removed every member of the name it is not claiming one of them, it is
    // deleting them. The file's order settles the name then: pair the two lists by place and let
    // the delete-versus-modify rule below answer for each one. A wrong place reads as a change,
    // which refuses, so the pairing can err towards saying so but never towards losing one.
    if ((mineBuckets.get(key) ?? []).length === 0) {
      const byPlace = pairPositional(baseIndexes, outsideIndexes);
      if (byPlace !== undefined) {
        for (const [bi, oi] of byPlace) {
          baseToOutside.set(bi, oi);
          outsideToBase.set(oi, bi);
        }
        continue;
      }
    }
    refuseAmbiguous(key, at(B, baseIndexes), at(O, outsideIndexes));
  }

  // Stage 3: line the base up with the tab, which is where deletions and renames show up.
  const baseToMine = new Map<number, number>();
  const mineToBase = new Map<number, number>();
  const tabOwnsBucket = new Set<string>();

  for (const [key, baseIndexes] of baseBuckets) {
    if (diskOwnsBucket.has(key)) continue;
    const mineIndexes = mineBuckets.get(key) ?? [];
    // Only exact copies pair here. The lone remainder of a name is paired after the rename
    // pass, so a pair of members who swapped names is seen as a swap and not as two members
    // who each stayed put.
    const paired = pairBucket(B, M, baseIndexes, mineIndexes, false);
    for (const [bi, mi] of paired.leftToRight) {
      baseToMine.set(bi, mi);
      mineToBase.set(mi, bi);
    }
  }

  const freeBase: number[] = [];
  for (const bi of B.keys()) {
    if (diskOwnsBucket.has(keyOf(B[bi] as Member)) || tabOwnsBucket.has(keyOf(B[bi] as Member))) continue;
    if (!baseToMine.has(bi)) freeBase.push(bi);
  }
  const freeMine: number[] = [];
  for (const mi of M.keys()) {
    if (diskOwnsBucket.has(keyOf(M[mi] as Member)) || tabOwnsBucket.has(keyOf(M[mi] as Member))) continue;
    if (!mineToBase.has(mi)) freeMine.push(mi);
  }
  for (const [bi, mi] of pairRenames(B, M, freeBase, freeMine)) {
    baseToMine.set(bi, mi);
    mineToBase.set(mi, bi);
  }

  // A member left on each side of one name is the same member edited on the tab; two of them
  // is again a question only the side the other never touched can answer.
  for (const [key, baseIndexes] of baseBuckets) {
    if (diskOwnsBucket.has(key) || tabOwnsBucket.has(key)) continue;
    const remBase = baseIndexes.filter((bi) => !baseToMine.has(bi));
    const remMine = (mineBuckets.get(key) ?? []).filter((mi) => !mineToBase.has(mi));
    if (remBase.length === 1 && remMine.length === 1) {
      baseToMine.set(remBase[0] as number, remMine[0] as number);
      mineToBase.set(remMine[0] as number, remBase[0] as number);
      continue;
    }
    if (remBase.length >= 1 && remMine.length >= 1) {
      const untouchedByDisk = sameSequence(at(O, outsideBuckets.get(key) ?? []), at(B, baseIndexes));
      if (untouchedByDisk) tabOwnsBucket.add(key);
      else refuseAmbiguous(key, at(B, baseIndexes), at(M, mineBuckets.get(key) ?? []));
    }
  }

  // The pairing is published before stage 4 can refuse, so the classification of a loss can be
  // checked against it rather than against the counting that made it.
  audit.baseToOutside = [...baseToOutside.entries()];
  audit.baseToMine = [...baseToMine.entries()];
  audit.ownedBucketKeys = [...diskOwnsBucket, ...tabOwnsBucket];
  // Stage 4: refuse rather than delete a change the file made while the tab was removing it.
  for (const bi of B.keys()) {
    const key = keyOf(B[bi] as Member);
    if (diskOwnsBucket.has(key) || tabOwnsBucket.has(key)) continue;
    if (ambiguousKeys.has(key) || baseToMine.has(bi)) continue;
    const oi = baseToOutside.get(bi);
    if (oi === undefined) continue;
    if (sameValue(B[bi], O[oi])) continue;
    if (disagreedKeys.has(key)) continue;
    disagreedKeys.add(key);
    conflicts.push(deleteModify(key, B[bi] as Member, O[oi] as Member, (mineBuckets.get(key) ?? []).length > 0));
  }

  if (conflicts.length > 0) {
    // Nothing is merged, so nothing is lost: the tab keeps exactly what it holds.
    return { merge: { team: mine, dropped: [], conflicts }, audit };
  }

  // Stage 5: emit in the file's order, then the members only the tab added.
  const members: Member[] = [];
  const dropped: string[] = [];
  const consumedMine = new Set<number>();

  const emittedBucket = new Set<string>();
  for (const key of diskOwnsBucket) audit.diskBucketMembers += (outsideBuckets.get(key) ?? []).length;
  for (const key of tabOwnsBucket) audit.tabBucketMembers += (mineBuckets.get(key) ?? []).length;
  for (const key of new Set([...diskOwnsBucket, ...tabOwnsBucket])) {
    audit.bucketBaseMembers += (baseBuckets.get(key) ?? []).length;
    for (const mi of mineBuckets.get(key) ?? []) consumedMine.add(mi);
  }
  // Every tab member that lines up with no base member is an addition, including one the file
  // added identically; `identicalAdditions` is the part of that the result does not gain.
  for (const mi of M.keys()) {
    if (mineToBase.has(mi)) continue;
    const addedKey = keyOf(M[mi] as Member);
    if (diskOwnsBucket.has(addedKey) || tabOwnsBucket.has(addedKey)) continue;
    audit.tabAdditions += 1;
  }

  for (let oi = 0; oi < O.length; oi += 1) {
    const disk = O[oi] as Member;
    const key = keyOf(disk);
    if (diskOwnsBucket.has(key)) {
      if (emittedBucket.has(key)) continue;
      emittedBucket.add(key);
      for (const index of outsideBuckets.get(key) ?? []) members.push(O[index] as Member);
      continue;
    }
    if (tabOwnsBucket.has(key)) {
      if (emittedBucket.has(key)) continue;
      emittedBucket.add(key);
      for (const index of mineBuckets.get(key) ?? []) members.push(M[index] as Member);
      continue;
    }

    const bi = outsideToBase.get(oi);
    if (bi === undefined) {
      audit.diskAdditions += 1;
      const twin = freeOf(M, mineToBase, consumedMine).find((mi) => sameValue(disk, M[mi]));
      if (twin !== undefined) {
        consumedMine.add(twin);
        audit.identicalAdditions += 1;
      }
      members.push(disk);
      continue;
    }
    const mi = baseToMine.get(bi);
    if (mi === undefined) {
      // The tab removed this member and the file cannot contradict that on its own.
      if (sameValue(B[bi], disk)) audit.tabDeleted += 1;
      continue;
    }
    audit.merged += 1;
    members.push(mergeMember(B[bi], disk, M[mi] as Member));
  }

  for (const mi of M.keys()) {
    if (mineToBase.has(mi) || consumedMine.has(mi)) continue;
    const key = keyOf(M[mi] as Member);
    if (diskOwnsBucket.has(key) || tabOwnsBucket.has(key)) continue;
    members.push(M[mi] as Member);
  }

  for (const bi of B.keys()) {
    const key = keyOf(B[bi] as Member);
    if (diskOwnsBucket.has(key) || tabOwnsBucket.has(key)) continue;
    if (baseToOutside.has(bi)) continue;
    audit.diskDeleted += 1;
    const mi = baseToMine.get(bi);
    if (mi === undefined) {
      audit.mutualDeleted += 1;
      continue;
    }
    if (sameValue(B[bi], M[mi] as Member)) {
      audit.diskDeletedUnchanged += 1;
      continue;
    }
    // The tab was still working on a member the file no longer holds: the edit lands nowhere,
    // so the person hears about it instead of finding it gone later.
    dropped.push(droppedLabel(B[bi] as Member));
  }

  const fields: Fields = { ...outside };
  const baseFields = base as Fields;
  const mineFields = mine as Fields;
  for (const field of TEAM_FIELDS) mergeTeamField(field, baseFields, fields, mineFields);

  return { merge: { team: { ...fields, members } as TeamFile, dropped, conflicts }, audit };
}

/** The tab's members that line up with no base member and have not been written yet. */
function freeOf(
  mine: readonly Member[],
  mineToBase: ReadonlyMap<number, number>,
  consumed: ReadonlySet<number>,
): number[] {
  return [...mine.keys()].filter((mi) => !mineToBase.has(mi) && !consumed.has(mi));
}

function ambiguousIdentity(key: string, baseSide: readonly Member[], otherSide: readonly Member[]): MergeConflict {
  const names = [...new Set([...baseSide, ...otherSide].map(droppedLabel))];
  const who =
    key === ""
      ? "the members with no name"
      : `the members named ${names.map((each) => `"${each}"`).join(" and ")}`;
  return {
    kind: "ambiguous-identity",
    key,
    names,
    message:
      `${who} cannot be matched with the members in the file: they share a name and both sides ` +
      `changed them, so nothing says which is which. Give each member a name of its own, or ` +
      `discard the tab's changes and load the file.`,
  };
}

/**
 * A member's fields as words a person can compare with the row on screen, so "restore what the
 * file said" is something they can read here rather than go and check somewhere else.
 */
function describeFields(member: Member | undefined): string {
  if (member === undefined) return "nothing";
  const shown = Object.entries(member)
    .filter(([, value]) => typeof value === "string" || typeof value === "boolean" || typeof value === "number")
    .slice(0, 4)
    .map(([field, value]) => `${field} ${JSON.stringify(value)}`);
  return shown.length === 0 ? "no fields the editor shows" : shown.join(", ");
}

/**
 * The file changed a member the tab's side of the merge can no longer point at. The tab either
 * deleted it outright or moved it out from under its name; both are said the same way, because
 * from here they are the same problem - the merge cannot tell which copy is which, and it will
 * not guess. The line names the name in dispute, shows what the file's copy holds, and gives the
 * two things the person can actually do.
 */
function deleteModify(key: string, baseMember: Member, fileMember: Member, tabHoldsKey: boolean): MergeConflict {
  const name = droppedLabel(baseMember);
  const fileCopy = describeFields(fileMember);
  const where = tabHoldsKey
    ? "the tab's row for that name no longer matches it"
    : "the tab no longer holds a member that can be it";
  return {
    kind: "delete-modify",
    key,
    names: [name],
    fileCopy,
    message:
      `"${name}" is in dispute. The file has ${fileCopy} while ${where}, so the merge cannot ` +
      `tell which copy is which and wrote nothing. Give each member a name of its own, or ` +
      `discard the tab's changes and load the file.`,
  };
}
