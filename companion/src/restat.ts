/**
 * Moves records onto a new ladder (GM, 2026-12-24: no roles, no doubled tank HP, fights of the planned length; DND/Content/
 * magic-math/decisions.md): a person keeps
 * their place inside their rank's HP band (a frail one stays frail), and their damage comes from the
 * new kit. To-hit, AC and DCs stay unless the person changes rank. Names, texts and everything the
 * table established stay as they are. `npm run restat` runs it over a world (dry by default).
 */

import { diceFor, EDGE_SHARE, kitFor, powerAvg, type Rank } from "./balance";
import { HP_BANDS, roundHp } from "./rules";
import type { StatBlock } from "./actor";
import type { NRecord } from "./store";

/** The ladder this move brings, in the names of the copies it leaves behind. */
export const LADDER = "no-roles-2026-12-24";

/** The bands of 2026-12-23, to read where a person sat in theirs. */
export const OLD_HP_BANDS: Record<string, [number, number]> = {
  villager: [10, 40],
  guard: [120, 200],
  soldier: [220, 460],
  veteran: [2_500, 4_100],
  captain: [8_600, 14_000],
  general: [32_000, 50_000],
  archmage: [48_000, 80_000],
  monarch: [63_000, 98_000],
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
  const kit = kitFor(rank);
  const moved = rank !== oldRank;
  const offBand = !!s.offBand?.trim();
  const per = kit.damagePerRound / Math.max(1, kit.attacksPerRound);
  const stat = {
    ...s,
    hp: ownHp ?? restatHp(s.hp, oldRank, rank, offBand),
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
