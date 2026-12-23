/**
 * World rules the engine enforces on top of the schemas (design doc, "World rules the engine
 * enforces").
 *
 * The ladder (GM, 2026-12-22; DND/Content/magic-math/decisions.md and ladder.md): HP = D&D sheet HP x
 * 2^(Blume/100), so every 100 Blume doubles HP and damage. Villagers (farmers included), guards and
 * soldiers are Ogeia's people and keep fixed numbers: villagers at most 40 HP. From veteran up a rank is
 * placed against the party (240 bound Blume at the start, x5.3): a veteran falls in a third of a party
 * round, a captain in one, a general in 2.5, an archmage in 4, a monarch in 5. The party's round is the GM's
 * measure of 2026-12-23 (55% of everyone's best round: 2,000 x5.3, and 3,000 x5.3 in a boss fight, so from
 * general up), which put HP from veteran up three to four and a half times higher. Species move a creature
 * up or down inside its band. Everything above monarch the GM builds by hand ("unranked").
 */

import { COMBAT_ROLES, INTENSITIES, RANKS, SIZES } from "./schema";

export type Rank = (typeof RANKS)[number];

/** HP band per rank. "unranked" (Dracula and other plot characters) has none. */
export const HP_BANDS: Record<Exclude<Rank, "unranked">, [number, number]> = {
  villager: [10, 40],
  guard: [120, 200],
  soldier: [220, 460],
  veteran: [2_500, 4_100],
  captain: [8_600, 14_000],
  general: [32_000, 50_000],
  archmage: [48_000, 80_000],
  monarch: [63_000, 98_000],
};

export type CombatRole = (typeof COMBAT_ROLES)[number];

/**
 * Roles (GM, 2026-12-24): one thing counts double, for player characters and NPCs alike. A rank's own numbers are the
 * average, so from veteran up HP and hits start 0.7 lower and the role doubles its own: a tank ends at 1.4 HP and
 * 0.7 hits, a damage dealer the reverse, a healer at 0.7 of both with healing doubled. HP x hits stays about the same
 * for the first two, so a rank is as dangerous as before. How they fight is theirs, not the role's.
 */
export const ROLE_STATS: Record<CombatRole, { hp: number; hit: number }> = {
  tank: { hp: 1.4, hit: 0.7 },
  damage: { hp: 0.7, hit: 1.4 },
  healer: { hp: 0.7, hit: 0.7 },
};
const NO_ROLE = { hp: 1, hit: 1 };
/** Roles start at veteran; the people of Ogeia have none. */
export function hasRole(rank: string | undefined): boolean {
  const band = rank && rank !== "unranked" ? HP_BANDS[rank as keyof typeof HP_BANDS] : undefined;
  return !!band && band[0] >= HP_BANDS.veteran[0];
}
/** What a role does to a rank's numbers: nothing below veteran, or without one. */
export function roleStats(rank: string | undefined, role: string | undefined): { hp: number; hit: number } {
  return hasRole(rank) ? ROLE_STATS[role as CombatRole] ?? NO_ROLE : NO_ROLE;
}

/** HP as it is written on a sheet: tens, and hundreds from ten thousand up. */
export const roundHp = (hp: number) => (hp >= 10_000 ? Math.round(hp / 100) * 100 : hp >= 100 ? Math.round(hp / 10) * 10 : Math.round(hp));

/** Blume band per rank (every 100 Blume doubles HP, damage and healing). */
export const BLUME_BANDS: Record<Exclude<Rank, "unranked">, [number, number]> = {
  villager: [0, 20],
  guard: [30, 50],
  soldier: [53, 83],
  veteran: [194, 214],
  captain: [338, 358],
  general: [414, 434],
  archmage: [435, 455],
  monarch: [467, 487],
};

/** A rank's Blume when the record gives none: the middle of its band. */
export function rankBlume(rank: string | undefined): number | undefined {
  const b = rank && rank !== "unranked" ? BLUME_BANDS[rank as keyof typeof BLUME_BANDS] : undefined;
  return b ? Math.round((b[0] + b[1]) / 2) : undefined;
}

/** A working's intensity on the success line (Minor 1 .. Ruinous 5); older workings without one count as Moderate. */
export function intensityValue(intensity: string | undefined): number {
  const i = INTENSITIES.indexOf((intensity ?? "Moderate") as (typeof INTENSITIES)[number]);
  return i < 0 ? 2 : i + 1;
}

/** The d20 line a working needs (GM, 2026-12-20): 9 + intensity + 2 x size, so 10 (Minor Personal) to 20 (Ruinous Cataclysm). */
export function successLine(size: string, intensity: string | undefined): number {
  return 9 + intensityValue(intensity) + 2 * Math.max(0, SIZES.indexOf(size as (typeof SIZES)[number]));
}

/** The largest effect a Sphere rating reaches: 1-2 Personal, 3 Area, 4 Environment, 5 Cataclysm. */
export function sizeCap(rating: number): (typeof SIZES)[number] {
  return rating >= 5 ? "Cataclysm" : rating === 4 ? "Environment" : rating === 3 ? "Area" : "Personal";
}

export interface PersonLike {
  rank?: string;
  combatRole?: string;
  /** offBand: the GM's reason this person's HP sits outside their rank's band; the band check then steps aside. */
  static?: { hp?: number; powers?: Array<{ name: string }>; offBand?: string };
  dynamic?: { spheres?: Record<string, number>; only?: boolean; tricks?: Array<{ name: string; sphere: string; size: string; intensity?: string }> };
}

/** Rule problems for a person record ("path: problem" lines, empty when it obeys the rules). */
export function personRules(p: PersonLike): string[] {
  const errs: string[] = [];
  const own = p.rank && p.rank !== "unranked" ? HP_BANDS[p.rank as keyof typeof HP_BANDS] : undefined;
  // A role stretches the band its own way; an HP that was set before the role still fits.
  const lean = roleStats(p.rank, p.combatRole).hp;
  const band = own && [Math.round(own[0] * Math.min(1, lean)), Math.round(own[1] * Math.max(1, lean))] as const;
  const hp = p.static?.hp;
  if (band && hp !== undefined && !p.static?.offBand?.trim() && (hp < band[0] || hp > band[1])) errs.push(`$.static.hp: a ${p.rank} has ${band[0].toLocaleString("en")} to ${band[1].toLocaleString("en")} HP, not ${hp.toLocaleString("en")}`);
  if (p.dynamic?.only && p.static?.powers?.length) errs.push("$.static.powers: this person uses only dynamic magic, so they have no static spells or innate powers");
  for (const [i, t] of (p.dynamic?.tricks ?? []).entries()) {
    const rating = p.dynamic?.spheres?.[t.sphere];
    if (!rating) {
      errs.push(`$.dynamic.tricks[${i}]: "${t.name}" uses ${t.sphere}, which this person does not have`);
      continue;
    }
    const cap = sizeCap(rating);
    if (SIZES.indexOf(t.size as (typeof SIZES)[number]) > SIZES.indexOf(cap)) errs.push(`$.dynamic.tricks[${i}]: ${t.sphere} ${rating} reaches ${cap} effects, not ${t.size}`);
    // The intensity cap (GM, 2026-12-22): a working hits no harder than its Sphere rating (Minor 1 .. Ruinous 5).
    if (t.intensity && intensityValue(t.intensity) > rating) errs.push(`$.dynamic.tricks[${i}]: ${t.sphere} ${rating} reaches ${INTENSITIES[rating - 1]} at most, not ${t.intensity}`);
  }
  return errs;
}
