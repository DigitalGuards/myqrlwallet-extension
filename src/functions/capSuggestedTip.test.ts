import { describe, expect, it } from "vitest";
import {
  ABSOLUTE_MAX_PRIORITY_FEE_PER_GAS,
  MAX_TIP_LEVEL_MULTIPLIER,
  MAX_TIP_OVER_BASE_FEE,
  MIN_TIP_ALLOWANCE,
  capSuggestedTip,
} from "./capSuggestedTip";

const G = 1_000_000_000n;

describe("capSuggestedTip", () => {
  it.each([0n, 1n, 2n * G, 10n * G, 25n * G])(
    "leaves an ordinary suggestion of %s alone",
    (tip) => {
      expect(capSuggestedTip(tip, 7n)).toBe(tip);
    },
  );

  it("caps at half the floor while the base fee is near zero", () => {
    expect(capSuggestedTip(100n * G, 7n)).toBe(25n * G);
    expect(capSuggestedTip(10n ** 30n, 0n)).toBe(25n * G);
  });

  it("follows the base fee on a busy chain and stops at the absolute limit", () => {
    expect(capSuggestedTip(90n * G, 10n * G)).toBe(90n * G);
    expect(capSuggestedTip(150n * G, 10n * G)).toBe(100n * G);
    expect(capSuggestedTip(9_000n * G, 400n * G)).toBe(500n * G);
  });

  it("never raises, and the highest tier stays within the limit", () => {
    for (const tip of [0n, 1n, G, 26n * G, 1_001n * G, 10n ** 30n]) {
      for (const base of [0n, 7n, G, 3n * G, 51n * G, 4_000n * G]) {
        const capped = capSuggestedTip(tip, base);
        const relative = base * MAX_TIP_OVER_BASE_FEE;
        const highest = capped * MAX_TIP_LEVEL_MULTIPLIER;
        expect(capped <= tip).toBe(true);
        expect(highest <= ABSOLUTE_MAX_PRIORITY_FEE_PER_GAS).toBe(true);
        expect(
          highest <=
            (relative > MIN_TIP_ALLOWANCE ? relative : MIN_TIP_ALLOWANCE),
        ).toBe(true);
      }
    }
  });
});
