import { describe, expect, it } from "vitest";
import { HealthController } from "./health.controller";

describe("HealthController", () => {
  it("reports ok and both languages", () => {
    expect(new HealthController().check()).toEqual({ status: "ok", languages: ["en", "mr"] });
  });
});
