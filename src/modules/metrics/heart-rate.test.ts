import { describe, expect, it } from "vitest";
import { karvonenZones, timeInZones, zoneOf, type HrProfile } from "./heart-rate.js";
import { trimpFromAverage, trimpFromSamples } from "./trimp.js";

const profile: HrProfile = { maxHr: 190, restingHr: 50 };

describe("zones de Karvonen", () => {
  it("FC cible = repos + % × réserve (réserve = 140)", () => {
    expect(karvonenZones(profile)).toEqual([
      { zone: 1, minHr: 120, maxHr: 134 },
      { zone: 2, minHr: 134, maxHr: 148 },
      { zone: 3, minHr: 148, maxHr: 162 },
      { zone: 4, minHr: 162, maxHr: 176 },
      { zone: 5, minHr: 176, maxHr: 190 },
    ]);
  });

  it("zoneOf : borne basse incluse, 0 sous la zone 1, 5 au-delà de la FC max", () => {
    const zones = karvonenZones(profile);
    expect(zoneOf(119, zones)).toBe(0);
    expect(zoneOf(120, zones)).toBe(1);
    expect(zoneOf(134, zones)).toBe(2);
    expect(zoneOf(189, zones)).toBe(5);
    expect(zoneOf(205, zones)).toBe(5);
  });

  it.each([
    [{ maxHr: 150, restingHr: 160 }],
    [{ maxHr: 300, restingHr: 50 }],
    [{ maxHr: 190, restingHr: 10 }],
  ])("refuse un profil invraisemblable %j", (p) => {
    expect(() => karvonenZones(p)).toThrow(RangeError);
  });

  it("temps par zone, en ignorant les pauses de plus de 60 s", () => {
    // 0→600 s en zone 2 (140 bpm), pause de 300 s, puis 600 s en zone 4 (170 bpm)
    const t = [0, 600, 900, 1500];
    const hr = [140, 140, 170, 170];
    expect(timeInZones({ t: expandT(t), hr: expandHr(t, hr) }, profile)).toEqual([0, 0, 600, 0, 600, 0]);
  });
});

describe("TRIMP de Banister", () => {
  it("à partir de la FC moyenne : 60 min à 150 bpm (homme 108,10 ; femme 90,42)", () => {
    expect(trimpFromAverage({ durationSec: 3600, avgHr: 150 }, profile, "male")).toBeCloseTo(108.09536, 4);
    expect(trimpFromAverage({ durationSec: 3600, avgHr: 150 }, profile, "female")).toBeCloseTo(90.41791, 4);
  });

  it("une FC sous le repos ne produit pas de charge négative", () => {
    expect(trimpFromAverage({ durationSec: 3600, avgHr: 40 }, profile, "male")).toBe(0);
  });

  it("intégré sur la série : 30 min à 120 bpm puis 30 min à 170 bpm = 110,40", () => {
    const t = Array.from({ length: 3601 }, (_, i) => i);
    const hr = t.map((s) => (s <= 1800 ? 120 : 170));
    expect(trimpFromSamples({ t, hr }, profile, "male")).toBeCloseTo(110.39783, 3);
  });

  it("la série pondère davantage le fractionné que la moyenne seule", () => {
    const t = Array.from({ length: 3601 }, (_, i) => i);
    const hr = t.map((s) => (s <= 1800 ? 120 : 170)); // moyenne 145 bpm
    expect(trimpFromSamples({ t, hr }, profile, "male")).toBeGreaterThan(
      trimpFromAverage({ durationSec: 3600, avgHr: 145 }, profile, "male"),
    );
  });

  it("ignore les mesures manquantes et les pauses", () => {
    const withGap = { t: [0, 1, 2, 500, 501], hr: [150, 150, null, 150, 150] };
    // seuls les intervalles 0→1 et 500→501 comptent : 2 secondes à 150 bpm
    expect(trimpFromSamples(withGap, profile, "male")).toBeCloseTo((108.09536 / 3600) * 2, 6);
  });
});

/** Échantillonne une série par paliers à 1 s, en reproduisant les pauses (pas d'échantillon pendant la pause). */
function expandT(t: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < t.length - 1; i += 2) for (let s = t[i]!; s <= t[i + 1]!; s++) out.push(s);
  return out;
}
function expandHr(t: number[], hr: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < t.length - 1; i += 2) for (let s = t[i]!; s <= t[i + 1]!; s++) out.push(hr[i]!);
  return out;
}
