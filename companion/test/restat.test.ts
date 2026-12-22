import { describe, expect, it } from "vitest";
import { kitFor } from "../src/balance";
import { restatHp, restatPerson } from "../src/restat";

const attack = { name: "Horn Butt", kind: "melee", damageType: "piercing", toHit: 13, dice: { number: 3, die: 10, bonus: 6 } };

describe("restat: records onto the ladder of 2026-12-22", () => {
  it("keeps a person's place in their band, and scales the GM's own off-band HP with the band", () => {
    expect([restatHp(300, "villager", "villager", false), restatHp(600, "villager", "villager", false), restatHp(450, "villager", "villager", false)]).toEqual([10, 40, 25]);
    expect(restatHp(16_500, "captain", "captain", true)).toBe(10_800);
    expect(restatHp(1_150, "soldier", "guard", false)).toBe(160);
  });

  it("moves a soldier to guard with the guard kit's numbers, and keeps names and texts", () => {
    const rec = { id: "vinnet", name: "Vinnet", rank: "soldier", state: "alive", static: { hp: 1_110, ac: 18, cr: 9, attacksPerRound: 2, attacks: [attack], powers: [], trickDc: 19 } };
    const { record, change } = restatPerson(rec, "guard");
    const g = kitFor("guard");
    expect([record.rank, record.static.hp, record.static.ac, record.static.cr, record.static.trickDc, record.static.attacks[0].toHit, record.static.attacks[0].name]).toEqual(["guard", 160, g.ac, g.cr, g.dc, g.toHit, "Horn Butt"]);
    expect(change).toMatchObject({ rank: ["soldier", "guard"], hp: [1_110, 160] });
    expect(change!.hit[1]).toBeGreaterThanOrEqual(38);
    expect(change!.hit[1]).toBeLessThanOrEqual(42);
  });

  it("gives a captain the new hit, keeps to-hit and AC, and leaves a seed's bare HP bare", () => {
    const rec = { id: "c", name: "C", rank: "captain", state: "alive", static: { hp: 5_500, ac: 22, cr: 17, attacksPerRound: 3, attacks: [{ ...attack, toHit: 19 }], powers: [] } };
    const { record, change } = restatPerson(rec);
    expect([record.static.hp, record.static.ac, record.static.attacks[0].toHit]).toEqual([3_600, 22, 19]);
    expect(Math.abs(change!.hit[1] - kitFor("captain").damagePerRound)).toBeLessThanOrEqual(4);
    const seed = restatPerson({ id: "gm", name: "Grand Magus", rank: "archmage", state: "alive", static: { hp: 20_000 } });
    expect(seed.record.static).toEqual({ hp: 18_000 });
    expect(restatPerson({ id: "d", name: "Dracula", rank: "unranked", state: "alive", static: { hp: 9_999_999 } }).change).toBeUndefined();
  });

  it("writes an intensity on older tricks: Moderate keeps the old line, Minor on a rating-1 Sphere", () => {
    const rec = { id: "m", name: "Morvane", rank: "soldier", state: "alive", dynamic: { spheres: { Correspondence: 1, Forces: 3 }, tricks: [{ name: "Know the Beat", sphere: "Correspondence", size: "Personal" }, { name: "Gust", sphere: "Forces", size: "Area" }, { name: "Crack", sphere: "Forces", size: "Area", intensity: "Major" }] } };
    const { record, change } = restatPerson(rec);
    expect(record.dynamic.tricks.map((t: any) => t.intensity)).toEqual(["Minor", "Moderate", "Major"]);
    expect(change!.tricks).toEqual(["Know the Beat Minor", "Gust Moderate"]);
  });
});
