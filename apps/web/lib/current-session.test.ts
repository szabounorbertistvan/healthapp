import { describe, expect, it } from "vitest";
import { sessionAt } from "./current-session";

const RO = "Europe/Bucharest";
const LA = "America/Los_Angeles";
const s = (id: string, started_at: string, ...sets: string[]) => ({ id, started_at, logged_sets: sets.map((client_ts) => ({ client_ts })) });
const pick = (sessions: ReturnType<typeof s>[], at: string, tz = RO) => sessionAt(sessions, new Date(at), tz)?.id ?? null;

describe("sessionAt", () => {
  it("a workout running past 02:00 in Bucharest (UTC midnight) stays one", () => {
    expect(pick([s("a", "2026-12-27T23:30:00Z", "2026-12-27T23:50:00Z")], "2026-12-28T00:10:00Z")).toBe("a");
  });
  it("and so does one running past the person's own midnight", () => {
    expect(pick([s("a", "2026-12-27T21:30:00Z", "2026-12-27T21:55:00Z")], "2026-12-27T22:10:00Z")).toBe("a");
  });
  it("an evening workout in Los Angeles is not cut at 16:00 local", () => {
    expect(pick([s("a", "2026-12-27T18:00:00Z")], "2026-12-28T01:00:00Z", LA)).toBe("a");
  });
  it("the same day continues however long the break, the next morning does not", () => {
    const morning = s("a", "2026-12-27T06:00:00Z", "2026-12-27T06:30:00Z");
    expect(pick([morning], "2026-12-27T18:00:00Z")).toBe("a");
    const evening = s("b", "2026-12-27T20:00:00Z", "2026-12-27T21:00:00Z");
    expect(pick([evening], "2026-12-28T06:00:00Z")).toBeNull();
  });
  it("today's session wins over last night's", () => {
    const night = s("night", "2026-12-27T21:00:00Z", "2026-12-27T21:50:00Z");
    const today = s("today", "2026-12-27T22:30:00Z");
    expect(pick([night, today], "2026-12-27T23:00:00Z")).toBe("today");
  });
  it("a set done before midnight but sent later goes to the evening it was done", () => {
    const evening = s("evening", "2026-12-27T20:00:00Z", "2026-12-27T20:10:00Z");
    const next = s("next", "2026-12-28T16:00:00Z");
    expect(pick([evening, next], "2026-12-27T21:50:00Z")).toBe("evening");
  });
});
