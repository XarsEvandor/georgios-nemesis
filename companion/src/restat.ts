/**
 * Moves records onto a new ladder (GM, 2026-12-23: HP that fits what the party really deals; DND/Content/
 * magic-math/decisions.md): a person keeps
 * their place inside their rank's HP band (a frail one stays frail), and their damage comes from the
 * new kit. To-hit, AC and DCs stay unless the person changes rank. Names, texts and everything the
 * table established stay as they are. `npm run restat` runs it over a world (dry by default).
 */

import { diceFor, EDGE_SHARE, kitFor, powerAvg, type Rank } from "./balance";
import { hasRole, HP_BANDS, roleStats, roundHp, type CombatRole } from "./rules";
import type { StatBlock } from "./actor";
import type { NRecord } from "./store";

/** The ladder this move brings, in the names of the copies it leaves behind. */
export const LADDER = "party-damage-2026-12-23";

/** The bands of 2026-12-22, to read where a person sat in theirs. */
export const OLD_HP_BANDS: Record<string, [number, number]> = {
  villager: [10, 40],
  guard: [120, 200],
  soldier: [220, 460],
  veteran: [840, 1_400],
  captain: [2_800, 4_400],
  general: [7_000, 11_000],
  archmage: [11_000, 18_000],
  monarch: [14_000, 22_000],
};

/** New HP: the same place in the new band as in the old one; off-band HP (the GM's own) scales with the band's middle. */
export function restatHp(hp: number, oldRank: string, newRank: Rank, offBand: boolean): number {
  const [olo, ohi] = OLD_HP_BANDS[oldRank] ?? HP_BANDS[newRank];
  const [nlo, nhi] = HP_BANDS[newRank as Exclude<Rank, "unranked">];
  if (offBand) return roundHp((hp * (nlo + nhi)) / (olo + ohi));
  const at = Math.min(1, Math.max(0, (hp - olo) / (ohi - olo)));
  return roundHp(nlo + at * (nhi - nlo));
}

export interface PersonChange {
  id: string;
  name: string;
  rank: [string, string];
  hp: [number, number];
  /** One round of their damage on one target when every attack hits. */
  hit: [number, number];
  offBand?: boolean;
  /** Workings that got an intensity: Moderate keeps the old success lines (11, 13, 15, 17); Minor on a rating-1 Sphere. */
  tricks?: string[];
}

/** Older workings get an explicit intensity: Moderate (their success line stays where it was), Minor on a rating-1 Sphere. */
export function withIntensity(rec: NRecord): { record: NRecord; set: string[] } {
  const tricks = rec.dynamic?.tricks as Array<{ name: string; sphere: string; intensity?: string }> | undefined;
  if (!tricks?.some((t) => !t.intensity)) return { record: rec, set: [] };
  const set: string[] = [];
  const next = tricks.map((t) => {
    if (t.intensity) return t;
    const intensity = (rec.dynamic?.spheres?.[t.sphere] ?? 2) < 2 ? "Minor" : "Moderate";
    set.push(`${t.name} ${intensity}`);
    return { ...t, intensity };
  });
  return { record: { ...rec, dynamic: { ...rec.dynamic, tricks: next } }, set };
}

const avg = (d: { number: number; die: number; bonus: number }) => Math.floor((d.number * (d.die + 1)) / 2) + d.bonus;
const roundOf = (s: Partial<StatBlock>) => (s.attacks?.[0] ? avg(s.attacks[0].dice) * (s.attacksPerRound ?? 1) : 0);

/** A person on the new ladder, and what changed. Unranked people and people without numbers come back as they were. */
export function restatPerson(given: NRecord, newRank?: Rank, ownHp?: number): { record: NRecord; change?: PersonChange } {
  const { record: rec, set } = withIntensity(given);
  const oldRank = String(rec.rank ?? "");
  const s = rec.static as StatBlock & { offBand?: string; trickDc?: number } | undefined;
  if (!s?.hp || !oldRank || oldRank === "unranked") return { record: rec, ...(set.length ? { change: { id: rec.id, name: String(rec.name), rank: [oldRank, oldRank], hp: [0, 0], hit: [0, 0], tricks: set } } : {}) };
  const rank = (newRank ?? oldRank) as Rank;
  const kit = kitFor(rank, rec.combatRole);
  const moved = rank !== oldRank;
  const offBand = !!s.offBand?.trim();
  const per = kit.damagePerRound / Math.max(1, kit.attacksPerRound);
  const stat = {
    ...s,
    // Their place in the band is read without the lean of their role, and the lean comes back after.
    hp: ownHp ?? (offBand ? restatHp(s.hp, oldRank, rank, true) : roundHp(restatHp(s.hp / roleStats(oldRank, rec.combatRole).hp, oldRank, rank, false) * roleStats(rank, rec.combatRole).hp)),
    ...(moved ? { ac: kit.ac, cr: kit.cr, ...(s.trickDc !== undefined ? { trickDc: kit.dc } : {}) } : {}),
    // A record with only some numbers (a seed's HP) keeps only those.
    ...(s.attacks ? { attacks: s.attacks.map((a) => ({ ...a, ...(moved ? { toHit: kit.toHit } : {}), dice: diceFor(per, a.kind === "ranged" ? 8 : 10) })) } : {}),
    ...(s.powers ? { powers: s.powers.map((p) => ({ ...p, ...(moved ? { dc: kit.dc } : {}), ...(p.dice ? { dice: diceFor(powerAvg(p, kit), 10) } : {}) })) } : {}),
    ...(s.edges
      ? {
          edges: s.edges.map((e) => ({
            ...e,
            ...(moved && e.dc !== undefined ? { dc: kit.dc } : {}),
            ...(e.dice ? { dice: diceFor(kit.damagePerRound * EDGE_SHARE, 10) } : {}),
            ...(e.source && (e.source as { hp?: number }).hp ? { source: { ...e.source, ...kit.edgeSource } } : {}),
          })),
        }
      : {}),
    ...(moved && s.attacks ? { attacksPerRound: s.attacks.length ? kit.attacksPerRound : 0 } : {}),
  } as StatBlock;
  if (moved && stat.attacks?.length) stat.attacks = stat.attacks.map((a) => ({ ...a, dice: diceFor(kit.damagePerRound / Math.max(1, stat.attacksPerRound), a.kind === "ranged" ? 8 : 10) }));
  const record = { ...rec, rank, static: stat };
  return { record, change: { id: rec.id, name: String(rec.name), rank: [oldRank, rank], hp: [s.hp, stat.hp], hit: [roundOf(s), roundOf(stat)], ...(offBand ? { offBand } : {}), ...(set.length ? { tricks: set } : {}) } };
}

/**
 * Gives a person a role in a fight (or another one): HP and every damage number lean the role's way, the rest stays.
 * HP the GM set outside the band stays as it is. People below veteran, or without numbers, come back as they were.
 */
export function giveRole(rec: NRecord, role: CombatRole): { record: NRecord; change?: PersonChange & { role: string } } {
  const s = rec.static as StatBlock & { offBand?: string } | undefined, rank = String(rec.rank ?? "");
  if (!s?.hp || !hasRole(rank) || rec.combatRole === role) return { record: rec };
  const offBand = !!s.offBand?.trim(), from = roleStats(rank, rec.combatRole).hp, to = roleStats(rank, role).hp, kit = kitFor(rank as Rank, role);
  const stat = {
    ...s,
    hp: offBand ? s.hp : roundHp((s.hp / from) * to),
    ...(s.attacks ? { attacks: s.attacks.map((a) => ({ ...a, dice: diceFor(kit.damagePerRound / Math.max(1, s.attacksPerRound ?? kit.attacksPerRound), a.kind === "ranged" ? 8 : 10) })) } : {}),
    ...(s.powers ? { powers: s.powers.map((p) => (p.dice ? { ...p, dice: diceFor(powerAvg(p, kit), 10) } : p)) } : {}),
    ...(s.edges ? { edges: s.edges.map((e) => (e.dice ? { ...e, dice: diceFor(kit.damagePerRound * EDGE_SHARE, 10) } : e)) } : {}),
  } as StatBlock;
  return { record: { ...rec, combatRole: role, static: stat }, change: { id: rec.id, name: String(rec.name), rank: [rank, rank], role, hp: [s.hp, stat.hp], hit: [roundOf(s), roundOf(stat)], ...(offBand ? { offBand } : {}) } };
}
