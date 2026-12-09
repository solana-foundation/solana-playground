import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useRenderOnChange } from "./useRenderOnChange";

const Probe = () => {
  // The value an `onChange` not yet set up has, as a `PgCommon` getter gives it
  useRenderOnChange(
    undefined as unknown as Parameters<typeof useRenderOnChange>[0]
  );
  return <></>;
};

describe("hooks/useRenderOnChange", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("leaves no retry pending once the component unmounts", () => {
    const { unmount } = render(<Probe />);
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});
