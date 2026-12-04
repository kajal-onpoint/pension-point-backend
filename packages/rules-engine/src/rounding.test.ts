import { describe, expect, it } from "vitest";
import { Decimal, roundAmount } from "./index.js";

describe("roundAmount HALF_UP_RUPEE_PER_COMPONENT", () => {
  it("matches observed ZP rounding (golden RL-01)", () => {
    // DR = 0.6 x (8109 + 1622) = 5838.6 -> 5839; additional = 0.2 x 8109 = 1621.8 -> 1622
    expect(
      roundAmount(new Decimal("0.6").times(8109 + 1622), "HALF_UP_RUPEE_PER_COMPONENT").toNumber(),
    ).toBe(5839);
    expect(
      roundAmount(new Decimal("0.2").times(8109), "HALF_UP_RUPEE_PER_COMPONENT").toNumber(),
    ).toBe(1622);
  });
  it("rounds .5 up, without float error", () => {
    expect(roundAmount("0.5", "HALF_UP_RUPEE_PER_COMPONENT").toString()).toBe("1");
    expect(
      roundAmount(new Decimal("1.005").times(1000), "HALF_UP_RUPEE_PER_COMPONENT").toString(),
    ).toBe("1005");
  });
});
