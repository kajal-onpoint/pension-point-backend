import { describe, expect, it } from "vitest";
import { RULE_CATALOGUE, validateRuleValue } from "./catalogue.js";
import { OPTION_REGISTRY } from "./options.js";
import { RuleSet } from "./rules.js";
import { calculatePensionablePay } from "./service.js";

describe("rule catalogue", () => {
  it("lists every option in the registry", () => {
    const keys = new Set(RULE_CATALOGUE.map((d) => d.key));
    for (const k of Object.keys(OPTION_REGISTRY)) expect(keys.has(k), k).toBe(true);
  });

  it("validates values by kind", () => {
    expect(validateRuleValue("dr_rate", 0.53)).toBeNull();
    expect(validateRuleValue("dr_rate", "abc")).toBe("NOT_A_NUMBER");
    expect(validateRuleValue("dr_rate", 9)).toBe("OUT_OF_RANGE");
    expect(validateRuleValue("gratuity_emoluments_basis", "BASIC_PLUS_DA")).toBeNull();
    expect(validateRuleValue("gratuity_emoluments_basis", "BASIC_PLUS_HRA")).toBe("UNKNOWN_OPTION");
    expect(validateRuleValue("fp_enhanced_cap_to_service_pension", "yes")).toBe("NOT_A_BOOLEAN");
    expect(validateRuleValue("commutation_factor_table", [{ age: 60, factor: 8.287 }])).toBeNull();
    expect(validateRuleValue("no_such_key", 1)).toBe("UNKNOWN_RULE_KEY");
    expect(validateRuleValue("minimum_pension", null)).toBeNull();
  });
});

describe("notional increment (configurable, brief Part 3 §3.2)", () => {
  const base = {
    pensionable_pay_basis: "LAST_PAY",
    rounding_rule: "HALF_UP_RUPEE_PER_COMPONENT",
    notional_increment_rate: 0.03,
  };
  const pay = (rules: Record<string, unknown>, due: boolean) =>
    calculatePensionablePay(
      { last_pay: 50000, increment_due_next_day: due },
      RuleSet.fromValues(rules),
    );

  it("adds one increment when the rule grants it", () => {
    const r = pay({ ...base, notional_increment_rule: "ONE_INCREMENT_FOR_PENSION" }, true);
    expect(r.status === "OK" && r.outputs.pensionable_pay.toString()).toBe("51500");
  });
  it("adds nothing when the rule is NONE or absent, or the increment was not due", () => {
    const none = pay({ ...base, notional_increment_rule: "NONE" }, true);
    expect(none.status === "OK" && none.outputs.pensionable_pay.toString()).toBe("50000");
    const absent = pay(base, true);
    expect(absent.status === "OK" && absent.outputs.pensionable_pay.toString()).toBe("50000");
    const notDue = pay({ ...base, notional_increment_rule: "ONE_INCREMENT_FOR_PENSION" }, false);
    expect(notDue.status === "OK" && notDue.outputs.pensionable_pay.toString()).toBe("50000");
  });
  it("blocks when the corporation has not decided (null) and the case needs it", () => {
    const r = pay({ ...base, notional_increment_rule: null }, true);
    expect(r.status).toBe("BLOCKED");
  });
});
