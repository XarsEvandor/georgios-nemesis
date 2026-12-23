import { describe, expect, it } from "vitest";
import { kitFor } from "../src/balance";
import { giveRole, restatHp, restatPerson } from "../src/restat";
import { personRules, roleStats } from "../src/rules";

const attack = { name: "Horn Butt", kind: "melee", damageType: "piercing", toHit: 13, dice: { number: 3, die: 10, bonus: 6 } };

describe("restat: records onto the ladder of 2026-12-23", () => {
  it("keeps a person's place in their band, and scales the GM's own off-band HP with the band", () => {
    expect([restatHp(840, "veteran", "veteran", false), restatHp(1_400, "veteran", "veteran", false), restatHp(9_000, "general", "general", false)]).toEqual([2_500, 4_100, 41_000]);
    expect(restatHp(10_800, "captain", "captain", true)).toBe(33_900);
    expect(restatHp(340, "soldier", "guard", false)).toBe(160);
  });

  it("leaves the people of Ogeia as they are, and gives a person the GM's own HP when told", () => {
    for (const [rank, hp] of [["villager", 25], ["villager", 33], ["guard", 160], ["soldier", 390]] as const) expect(restatHp(hp, rank, rank, false)).toBe(hp);
    expect(restatPerson({ id: "arrow", name: "Arrow", rank: "captain", state: "alive", static: { hp: 10_800, offBand: "GM: tougher than the general" } }, undefined, 48_000).record.static).toMatchObject({ hp: 48_000 });
  });

  it("moves a soldier to guard with the guard kit's numbers, and keeps names and texts", () => {
    const rec = { id: "vinnet", name: "Vinnet", rank: "soldier", state: "alive", static: { hp: 340, ac: 18, cr: 9, attacksPerRound: 2, attacks: [attack], powers: [], trickDc: 19 } };
    const { record, change } = restatPerson(rec, "guard");
    const g = kitFor("guard");
    expect([record.rank, record.static.hp, record.static.ac, record.static.cr, record.static.trickDc, record.static.attacks[0].toHit, record.static.attacks[0].name]).toEqual(["guard", 160, g.ac, g.cr, g.dc, g.toHit, "Horn Butt"]);
    expect(change).toMatchObject({ rank: ["soldier", "guard"], hp: [340, 160] });
    expect(change!.hit[1]).toBeGreaterThanOrEqual(38);
    expect(change!.hit[1]).toBeLessThanOrEqual(42);
  });

  it("gives a captain the new hit, keeps to-hit and AC, and leaves a seed's bare HP bare", () => {
    const rec = { id: "c", name: "C", rank: "captain", state: "alive", static: { hp: 3_600, ac: 22, cr: 17, attacksPerRound: 3, attacks: [{ ...attack, toHit: 19 }], powers: [] } };
    const { record, change } = restatPerson(rec);
    expect([record.static.hp, record.static.ac, record.static.attacks[0].toHit]).toEqual([11_300, 22, 19]);
    expect(Math.abs(change!.hit[1] - kitFor("captain").damagePerRound)).toBeLessThanOrEqual(4);
    const seed = restatPerson({ id: "gm", name: "Grand Magus", rank: "archmage", state: "alive", static: { hp: 18_000 } });
    expect(seed.record.static).toEqual({ hp: 80_000 });
    expect(restatPerson({ id: "d", name: "Dracula", rank: "unranked", state: "alive", static: { hp: 9_999_999 } }).change).toBeUndefined();
  });

  it("writes an intensity on older tricks: Moderate keeps the old line, Minor on a rating-1 Sphere", () => {
    const rec = { id: "m", name: "Morvane", rank: "soldier", state: "alive", dynamic: { spheres: { Correspondence: 1, Forces: 3 }, tricks: [{ name: "Know the Beat", sphere: "Correspondence", size: "Personal" }, { name: "Gust", sphere: "Forces", size: "Area" }, { name: "Crack", sphere: "Forces", size: "Area", intensity: "Major" }] } };
    const { record, change } = restatPerson(rec);
    expect(record.dynamic.tricks.map((t: any) => t.intensity)).toEqual(["Minor", "Moderate", "Major"]);
    expect(change!.tricks).toEqual(["Know the Beat Minor", "Gust Moderate"]);
  });
});

describe("roles in a fight (GM, 2026-12-24)", () => {
  const captain = () => ({ id: "c", name: "C", rank: "captain", state: "alive", static: { hp: 11_300, ac: 22, cr: 17, attacksPerRound: 3, attacks: [{ ...attack, toHit: 19 }], powers: [] } });

  it("doubles one thing around the rank's average, and stays about as dangerous", () => {
    const [t, d, h, k] = [kitFor("captain", "tank"), kitFor("captain", "damage"), kitFor("captain", "healer"), kitFor("captain")];
    expect([t.hp, Math.round(t.damagePerRound), d.hp, Math.round(d.damagePerRound)]).toEqual([[12_040, 19_600], 343, [6_020, 9_800], 686]);
    expect([h.hp, Math.round(h.damagePerRound), t.ac, t.toHit, t.dc]).toEqual([d.hp, 343, k.ac, k.toHit, k.dc]);
    for (const x of [t, d]) expect((x.hp[1] * x.damagePerRound) / (k.hp[1] * k.damagePerRound)).toBeCloseTo(0.98);
  });

  it("starts at veteran: the people of Ogeia and unranked people keep their numbers", () => {
    for (const rank of ["villager", "guard", "soldier", "unranked", undefined]) expect(roleStats(rank, "tank")).toEqual({ hp: 1, hit: 1 });
    expect(kitFor("soldier", "damage")).toEqual(kitFor("soldier"));
    expect(giveRole({ id: "v", name: "V", rank: "villager", state: "alive", static: { hp: 25 } }, "tank").change).toBeUndefined();
  });

  it("gives, changes and repeats a role without drifting, and fits the band check", () => {
    const tank = giveRole(captain(), "tank");
    expect([tank.record.combatRole, tank.record.static.hp, tank.record.static.ac]).toEqual(["tank", 15_800, 22]);
    expect(tank.change!.hit[1]).toBeGreaterThan(335);
    expect(tank.change!.hit[1]).toBeLessThan(351);
    expect(giveRole(tank.record, "tank").change).toBeUndefined();
    expect(giveRole(tank.record, "damage").record.static.hp).toBe(7_900);
    expect(personRules({ ...giveRole({ ...captain(), static: { ...captain().static, hp: 14_000 } }, "tank").record, dynamic: undefined })).toEqual([]);
    expect(personRules({ rank: "captain", static: { hp: 19_000 } })[0]).toMatch(/a captain has/);
  });

  it("keeps the HP the GM set by hand", () => {
    const own = giveRole({ ...captain(), static: { ...captain().static, hp: 49_000, offBand: "GM: the muscle" } }, "tank");
    expect([own.record.static.hp, own.record.combatRole]).toEqual([49_000, "tank"]);
  });

  it("keeps a person's place in the band when a later ladder moves them", () => {
    const plain = restatPerson({ ...captain(), static: { ...captain().static, hp: 3_600 } }).record.static.hp;
    const tank = restatPerson({ ...captain(), combatRole: "tank", static: { ...captain().static, hp: 5_040 } }).record.static.hp;
    expect(tank).toBe(Math.round((plain * 1.4) / 100) * 100);
  });
});
