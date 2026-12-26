/**
 * The balance table: what each rank brings to a fight. Claude never picks these numbers; the
 * generator reads them here, so tuning the game is editing this one table.
 *
 * The ladder (GM, 2026-12-26 and 27; DND/Content/magic-math/decisions.md): every rank has a fixed height and the
 * party climbs past it. HP and damage are fixed numbers, never set against the party again. To-hit, AC, DCs and
 * saves never scale.
 */

import type { Card } from "./card";
import type { Ability, Dice, StatAttack, StatBlock, StatEdge, StatPower } from "./actor";
import { EDGE_RULES } from "./actor";
import { BLUME_BANDS, HP_BANDS, roundHp } from "./rules";
import type { INTENSITIES, SIZES } from "./schema";

export type Rank = "villager" | "guard" | "soldier" | "veteran" | "captain" | "general" | "archmage" | "monarch";

export interface RankKit {
  rank: Rank;
  cr: number;
  hp: [number, number];
  /** The rank's Blume band (rules.ts BLUME_BANDS). */
  blume: [number, number];
  ac: number;
  toHit: number;
  attacksPerRound: number;
  /** One round of their damage on one target when every attack hits (averages): the rank's hit. */
  damagePerRound: number;
  /** DC of innate powers, and of the saves a working's hazard allows. */
  dc: number;
  /** Most innate (static) powers. */
  powers: number;
  /** Average damage of a damaging innate power on one target, before the save; an area power deals AREA_SHARE of the hit. */
  powerDamage: number;
  /** Innate powers recharge on this or higher (d6). */
  recharge: number;
  /**
   * Edges in place of legendary actions and resistances (banned: the GM finds them cheap): fewest and
   * most. Each is a lair feature, trap, decoy, reaction or phase the party can see and counter.
   */
  edges: [number, number];
  /** HP and AC of a lair feature or trap that carries an edge: a few hits from one PC break it. */
  edgeSource: { hp: number; ac: number };
  /** Number of proficient saving throws and the size of the bonus they get. */
  saves: { count: number; bonus: number };
  /**
   * Six ability scores, strongest first; the card's ability order says which ability gets which. From veteran up they have
   * a shape like the players' (GM, 2026-12-25): one exaggerated peak and one real hole, so the table can look for the weak spot.
   */
  scores: [number, number, number, number, number, number];
  /** `peak`: exactly one Sphere stands at this level, the others below it (GM, 2026-12-26: every monarch has one Level 5 Sphere). */
  spheres: { count: [number, number]; max: number; peak?: number };
  tricks: [number, number];
  mayBeDynamicOnly: boolean;
}

/**
 * Set 2026-12-22, raised to the fixed heights 2026-12-27 (GM). Hits (damagePerRound): villager 5, guard 40, soldier 88,
 * veteran 300, captain 700, general 2,000, archmage 1,900, monarch 2,100. A single-target innate power deals one hit; an
 * area power AREA_SHARE of it per creature. Lair features and traps kept their HP when the ranks rose: one PC breaks a
 * veteran's in a swing or two and a monarch's in two or three rounds, and breaking them is how a party beats someone it
 * can't out-hit. To-hit, AC, DCs, saves and scores are the 2026-11-19
 * values (the villager's kept by the GM: two tanks soak single villagers, it should matter in swarms);
 * the guard sits between villager and soldier and keeps one innate power (the watch, thugs, priests
 * and mages of the fight books had one as soldiers).
 * No legendary actions or resistances (GM, 2026-12-05: "cheap"): bosses get edges the party can counter.
 */
export const KITS: Record<Rank, Omit<RankKit, "rank" | "hp" | "blume">> = {
  villager: { cr: 5, ac: 15, toHit: 10, attacksPerRound: 1, damagePerRound: 5, dc: 16, powers: 0, powerDamage: 0, recharge: 6, edges: [0, 0], edgeSource: { hp: 0, ac: 0 }, saves: { count: 1, bonus: 6 }, scores: [16, 14, 12, 10, 10, 8], spheres: { count: [1, 1], max: 2 }, tricks: [1, 1], mayBeDynamicOnly: false },
  guard: { cr: 4, ac: 16, toHit: 11, attacksPerRound: 2, damagePerRound: 40, dc: 17, powers: 1, powerDamage: 40, recharge: 6, edges: [0, 0], edgeSource: { hp: 0, ac: 0 }, saves: { count: 1, bonus: 7 }, scores: [17, 15, 12, 10, 10, 8], spheres: { count: [1, 1], max: 2 }, tricks: [1, 1], mayBeDynamicOnly: false },
  soldier: { cr: 9, ac: 18, toHit: 13, attacksPerRound: 2, damagePerRound: 88, dc: 19, powers: 1, powerDamage: 88, recharge: 6, edges: [0, 0], edgeSource: { hp: 0, ac: 0 }, saves: { count: 2, bonus: 8 }, scores: [18, 16, 13, 11, 11, 9], spheres: { count: [1, 2], max: 2 }, tricks: [2, 2], mayBeDynamicOnly: false },
  veteran: { cr: 13, ac: 20, toHit: 16, attacksPerRound: 2, damagePerRound: 300, dc: 22, powers: 1, powerDamage: 300, recharge: 5, edges: [0, 1], edgeSource: { hp: 1300, ac: 15 }, saves: { count: 2, bonus: 10 }, scores: [28, 18, 14, 12, 12, 8], spheres: { count: [2, 2], max: 3 }, tricks: [3, 3], mayBeDynamicOnly: false },
  captain: { cr: 17, ac: 22, toHit: 19, attacksPerRound: 3, damagePerRound: 700, dc: 25, powers: 2, powerDamage: 700, recharge: 5, edges: [1, 1], edgeSource: { hp: 2000, ac: 17 }, saves: { count: 3, bonus: 12 }, scores: [34, 20, 15, 13, 13, 8], spheres: { count: [2, 3], max: 3 }, tricks: [3, 4], mayBeDynamicOnly: false },
  general: { cr: 22, ac: 24, toHit: 22, attacksPerRound: 3, damagePerRound: 2000, dc: 28, powers: 2, powerDamage: 2000, recharge: 5, edges: [2, 2], edgeSource: { hp: 5000, ac: 19 }, saves: { count: 4, bonus: 14 }, scores: [36, 22, 16, 14, 14, 8], spheres: { count: [3, 3], max: 4 }, tricks: [3, 4], mayBeDynamicOnly: false },
  archmage: { cr: 26, ac: 22, toHit: 20, attacksPerRound: 2, damagePerRound: 1900, dc: 30, powers: 2, powerDamage: 1900, recharge: 5, edges: [2, 3], edgeSource: { hp: 7200, ac: 18 }, saves: { count: 4, bonus: 16 }, scores: [38, 22, 16, 14, 14, 8], spheres: { count: [3, 4], max: 5 }, tricks: [4, 4], mayBeDynamicOnly: true },
  monarch: { cr: 26, ac: 25, toHit: 22, attacksPerRound: 3, damagePerRound: 2100, dc: 28, powers: 2, powerDamage: 2100, recharge: 5, edges: [2, 3], edgeSource: { hp: 7200, ac: 20 }, saves: { count: 4, bonus: 15 }, scores: [40, 24, 18, 16, 16, 8], spheres: { count: [2, 3], max: 5, peak: 5 }, tricks: [3, 4], mayBeDynamicOnly: false },
};

/**
 * Damage of a working that hurts through the world (GM, 2026-12-22): to each creature caught, a share of
 * the caster's own hit (damagePerRound) by intensity, with the save its hazard allows (Dex to dodge,
 * Str to hold, Con to endure) at the caster's DC for half. Size decides who is caught, not how hard.
 * Massive and Ruinous break the area cap from captain up, so an NPC casts them only through a build-up
 * the table can see. Personal workings change the caster. Replaces the old share-of-max-HP TRICK_DAMAGE.
 */
export const TRICK_SHARE: Record<(typeof INTENSITIES)[number], number> = { Minor: 0.07, Moderate: 0.15, Major: 0.2, Massive: 0.5, Ruinous: 0.8 };

/** Who a working of each size catches. */
export const SIZE_REACH: Record<(typeof SIZES)[number], string> = {
  Personal: "changes the caster (armour, speed, a second shape); no area damage",
  Area: "one group, about 20 ft",
  Environment: "the whole battlefield or building",
  Cataclysm: "a district or a landscape",
};

/** Area damage per creature, as a share of the caster's hit. */
export const AREA_SHARE = 0.2;
/** Damage of an edge that hurts (a trap, a lair feature), as a share of the rank's hit. */
export const EDGE_SHARE = 0.15;

export function kitFor(rank: Rank): RankKit {
  const k = KITS[rank];
  if (!k) throw new Error(`no rank "${rank}"`);
  return { rank, hp: HP_BANDS[rank], blume: BLUME_BANDS[rank], ...k };
}

/** The kit in words, for Claude's prompt (limits only; numbers are added after). */
export function kitText(k: RankKit): string {
  return [
    `A ${k.rank} has ${k.hp[0].toLocaleString("en")} to ${k.hp[1].toLocaleString("en")} HP and ${k.blume[0]} to ${k.blume[1]} Blume.`,
    `Dynamic magic: ${k.spheres.count[0] === k.spheres.count[1] ? k.spheres.count[0] : `${k.spheres.count[0]} to ${k.spheres.count[1]}`} Sphere(s), each rated 1 to ${k.spheres.max}${k.spheres.peak ? `, exactly one of them at ${k.spheres.peak}` : ""}; ${k.tricks[0] === k.tricks[1] ? k.tricks[0] : `${k.tricks[0]} to ${k.tricks[1]}`} signature working(s), each with a size and an intensity (Minor, Moderate, Major, Massive, Ruinous) no higher than its Sphere rating (Minor 1 .. Ruinous 5).`,
    k.mayBeDynamicOnly ? "They may fight with dynamic magic alone (then give no attacks and no innate powers)." : `One to three attacks (weapons or natural); they make ${k.attacksPerRound} a round.`,
    k.rank === "guard"
      ? "Some guards have one innate power that calls for a saving throw (a priest's rite, an alchemist's flask); most have none: give one only when who they are calls for it."
      : k.powers ? `Up to ${k.powers} innate power(s) that call for a saving throw.` : "No innate powers.",
    "No legendary actions and no legendary resistances, ever.",
    k.edges[1] ? `${k.edges[0] === k.edges[1] ? k.edges[0] : `${k.edges[0]} to ${k.edges[1]}`} edge(s) in their place: each a ${Object.keys(EDGE_RULES).join(", ")} that the party can see and counter. ${Object.entries(EDGE_RULES).map(([kind, rule]) => `${kind}: ${rule}`).join(" ")}` : "No edges.",
  ].filter(Boolean).join(" ");
}

const avgDie = (d: number) => (d + 1) / 2;

/** The most dice of one kind worth rolling; a bigger blow is rolled in d100s (a general's 2,000 is 24d100 + 788, not 218d10). */
const MOST_DICE = 100;

/** Dice that average close to `target`: about 60% from dice, the rest a flat bonus. */
export function diceFor(target: number, die = 10): Dice {
  if (target <= 0) return { number: 0, die, bonus: 0 };
  const number = Math.max(1, Math.round((target * 0.6) / avgDie(die)));
  if (number > MOST_DICE && die < 100) return diceFor(target, 100);
  return { number, die, bonus: Math.max(0, Math.round(target - number * avgDie(die))) };
}

const SIZE_WORDS: Array<[RegExp, StatBlock["size"]]> = [
  [/hill giant|giant\b/i, "huge"],
  [/troll|ogre|minotaur|centaur|bull|horned|vampire lord|hag/i, "lg"],
  [/goblin|kobold|gnome|froglin|sprite/i, "sm"],
];
export function sizeOf(species: string): StatBlock["size"] {
  for (const [re, s] of SIZE_WORDS) if (re.test(species)) return s;
  return "med";
}

export function speedOf(species: string): StatBlock["speed"] {
  const s = species.toLowerCase();
  if (/centaur/.test(s)) return { walk: 50 };
  if (/harpy|winged|bat/.test(s)) return { walk: 20, fly: 50 };
  if (/merfolk|sahuagin|mer|shark/.test(s)) return { walk: 20, swim: 50 };
  if (/frog|toad|lizard|scaled/.test(s)) return { walk: 30, swim: 30 };
  if (/vampire|spider/.test(s)) return { walk: 30, climb: 30 };
  return { walk: 30 };
}

const ABILITIES: Ability[] = ["str", "dex", "con", "int", "wis", "cha"];

/**
 * Their six abilities, strongest first: the card's order when it names each once; otherwise read
 * off how they fight (a weaponless caster leads with Intelligence and Wisdom, an archer with
 * Dexterity, anyone else with Strength and Constitution).
 */
export function abilityOrder(card: Pick<Card, "attacks"> & { abilities?: Ability[] }): Ability[] {
  const given = card.abilities ?? [];
  if (given.length === 6 && ABILITIES.every((a) => given.includes(a))) return [...given];
  if (card.attacks.length === 0) return ["int", "wis", "con", "cha", "dex", "str"];
  if (card.attacks.every((a) => a.kind === "ranged")) return ["dex", "con", "wis", "str", "int", "cha"];
  return ["str", "con", "dex", "wis", "cha", "int"];
}

/** A power's average damage: one hit on one target, AREA_SHARE of it per creature in an area; half when damage is not its main effect. */
export function powerAvg(p: { effect: string; area: string }, kit: Pick<RankKit, "powerDamage">): number {
  const full = p.area === "one" ? kit.powerDamage : kit.powerDamage * AREA_SHARE;
  return p.effect === "damage" ? full : full / 2;
}

/** The stat block for a card at a rank. `rand` decides where in the HP band they fall. */
export function buildStatBlock(card: Card, kit: RankKit, rand: () => number): StatBlock {
  const [lo, hi] = kit.hp;
  const third = (hi - lo) / 3;
  const start = lo + third * (card.toughness === "frail" ? 0 : card.toughness === "hardy" ? 2 : 1);
  const raw = start + rand() * third, hp = raw >= 10_000 ? roundHp(raw) : Math.round(raw / 10) * 10;
  // The kit's six scores land in the card's ability order; the proficient saves are the first of them.
  const order = abilityOrder(card);
  const scores = Object.fromEntries(order.map((a, i) => [a, kit.scores[i]])) as Record<Ability, number>;
  // Everyone who lives through Ogeia is tough, so Constitution isn't a dump stat by chance. From veteran up it can be the
  // one real hole, when the card puts it last.
  const shaped = kit.scores[5] < kit.scores[4] - 3;
  if (!(shaped && order[5] === "con")) scores.con = Math.max(scores.con, kit.scores[1]);
  const saves = order.slice(0, kit.saves.count);
  const perAttack = kit.damagePerRound / Math.max(1, kit.attacksPerRound);
  const attacks: StatAttack[] = card.attacks.map((a) => ({
    name: a.name, kind: a.kind, damageType: a.damageType, toHit: kit.toHit,
    dice: diceFor(perAttack, a.kind === "ranged" ? 8 : 10), text: a.text,
  }));
  const powers: StatPower[] = card.powers.slice(0, kit.powers).map((p) => ({
    name: p.name, save: p.save, dc: kit.dc, effect: p.effect, damageType: p.damageType, area: p.area, recharge: kit.recharge, text: p.text,
    ...(p.damageType !== "none" ? { dice: diceFor(powerAvg(p, kit), 10) } : {}),
  }));
  return {
    hp: Math.min(hi, Math.max(lo, hp)), ac: kit.ac, cr: kit.cr, size: sizeOf(card.species), speed: speedOf(card.species),
    scores, saves, attacksPerRound: attacks.length ? kit.attacksPerRound : 0, attacks, powers,
    resistances: card.resistances, edges: (card.edges ?? []).slice(0, kit.edges[1]).map((e) => edgeStat(e, kit)), trickDc: kit.dc,
  };
}

/** A card's edge with the kit's numbers: the DC, damage for one that hurts, a source's HP and AC, a reaction's recharge. */
export function edgeStat(e: NonNullable<Card["edges"]>[number], kit: RankKit): StatEdge {
  const save = e.save && e.save !== "none" ? e.save : undefined;
  const hurts = !!save && !!e.damageType && e.damageType !== "none";
  return {
    name: e.name, kind: e.kind, text: e.text, counter: e.counter,
    ...(e.source?.trim() ? { source: { name: e.source.trim(), ...(kit.edgeSource.hp ? kit.edgeSource : {}) } } : {}),
    // The DC is there for every edge: the save it calls for, or the check that spots a trap or sees through a decoy.
    ...(save ? { save } : {}), dc: kit.dc,
    ...(hurts ? { dice: diceFor(kit.damagePerRound * EDGE_SHARE, 10), damageType: e.damageType } : {}),
    ...(e.kind === "reaction" ? { recharge: kit.recharge } : {}),
  };
}
