import { describe, expect, it } from "vitest";
import { DRAFT_WATERMARK, watermarkFor } from "./index.js";

describe("watermarkFor", () => {
  it("watermarks until go-live", () => {
    expect(watermarkFor(false)).toBe(DRAFT_WATERMARK);
    expect(watermarkFor(true)).toBeNull();
  });
});
