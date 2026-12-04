/**
 * A calculation that cannot proceed safely. The engine never guesses a statutory value:
 * when a rule is missing, null, ambiguous or an input is invalid it throws this error and
 * the caller shows the code to the user (codes are stable and map to i18n keys).
 *
 * Code shapes:
 *   RULE_NOT_CONFIGURED:<rule_key>
 *   RULE_REVISION_OVERLAP:<rule_key>
 *   UNKNOWN_OPTION:<rule_key>:<value>
 *   INVALID_RULE_VALUE:<rule_key>
 *   INVALID_INPUT:<field>
 *   COMMUTATION_FACTOR_MISSING:<age>
 *   COMPASSIONATE_ABOVE_CAP
 */
export class CalcBlockedError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "CalcBlockedError";
    this.code = code;
  }
}

export function blocked(code: string): never {
  throw new CalcBlockedError(code);
}
