import { Profiler } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NUDGE_DELAYS_MS, ScreenNudge } from "./screen-nudge";

type Callback = (list: { getEntries: () => { initiatorType: string; name: string }[] }) => void;

describe("ScreenNudge", () => {
  let answer: (name: string, initiatorType?: string) => void;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("PerformanceObserver", class {
      constructor(cb: Callback) {
        answer = (name, initiatorType = "fetch") => cb({ getEntries: () => [{ initiatorType, name }] });
      }
      observe() {}
      disconnect() {}
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function mount() {
    const renders = vi.fn();
    render(<Profiler id="nudge" onRender={renders}><ScreenNudge /></Profiler>);
    renders.mockClear();
    // one step per timer: React batches updates that fall inside one act()
    const wait = () => NUDGE_DELAYS_MS.forEach((ms, i) => act(() => void vi.advanceTimersByTime(ms - (NUDGE_DELAYS_MS[i - 1] ?? 0))));
    return { renders, wait };
  }

  it("updates a few times after the app's own server answers, then stops", () => {
    const { renders, wait } = mount();
    answer(`${window.location.origin}/today`);
    answer(`${window.location.origin}/today`);
    wait();
    expect(renders).toHaveBeenCalledTimes(NUDGE_DELAYS_MS.length);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(renders).toHaveBeenCalledTimes(NUDGE_DELAYS_MS.length);
  });

  it("ignores other hosts and files the page loads", () => {
    const { renders, wait } = mount();
    answer("https://elsewhere.test/x");
    answer(`${window.location.origin}/logo.png`, "img");
    wait();
    expect(renders).not.toHaveBeenCalled();
  });
});
