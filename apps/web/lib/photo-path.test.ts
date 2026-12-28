import { describe, expect, it } from "vitest";
import { isOwnProgressPhoto, progressFolder } from "./photo-path";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("isOwnProgressPhoto", () => {
  it("accepts the id a signed upload ends up with", () => {
    expect(isOwnProgressPhoto(ME, `${progressFolder(ME)}/2026-12-28_front_ab12cd34`)).toBe(true);
  });
  it("refuses someone else's photo, and every way of dressing it up as one's own", () => {
    for (const path of [
      `${progressFolder(OTHER)}/2026-12-28_front_ab12cd34`,
      `${progressFolder(ME)}/../${OTHER}/2026-12-28_front_ab12cd34`,
      `${progressFolder(ME)}x/2026-12-28_front_ab12cd34`,
      `${progressFolder(ME)}/`, progressFolder(ME), "voinic/progress/", "", null, undefined, 7,
    ]) expect(isOwnProgressPhoto(ME, path), String(path)).toBe(false);
    expect(isOwnProgressPhoto("", "voinic/progress//x")).toBe(false);
  });
});
