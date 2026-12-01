import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import StatusDot, { connectionState } from "./StatusDot";

describe("StatusDot", () => {
  afterEach(cleanup);

  const renderDot = (props: Parameters<typeof StatusDot>[0]) => {
    const { container } = render(<StatusDot {...props} />);
    const dot = container.firstElementChild;
    if (!(dot instanceof HTMLElement)) {
      throw new Error("StatusDot rendered no element");
    }
    return dot;
  };

  it("fills a connected dot with the indicator green and gives it the inner edge", () => {
    const dot = renderDot({ state: "on" });

    expect(dot).toHaveAttribute("data-status", "on");
    expect(dot).toHaveClass("bg-status-on");
    expect(dot.className).toContain(
      "inset_0_0_0_1px_hsl(var(--status-on-edge))",
    );
  });

  it("does not reuse the button green, which is too dark to read at this size in the light theme", () => {
    expect(renderDot({ state: "on" })).not.toHaveClass("bg-constructive");
  });

  it("draws a dot without a connection as an open ring in the destructive color", () => {
    const dot = renderDot({ state: "off" });

    expect(dot).toHaveAttribute("data-status", "off");
    expect(dot).toHaveClass("border-2", "border-destructive");
    expect(dot).not.toHaveClass("bg-destructive");
    expect(dot.className).not.toContain("--status-on-edge");
  });

  it("keeps the connected and the starting dot filled, with no ring border", () => {
    for (const state of ["on", "loading"] as const) {
      const dot = renderDot({ state });
      expect(dot).not.toHaveClass("border-2");
      expect(dot.className).toMatch(/\bbg-(status-on|secondary)\b/);
      cleanup();
    }
  });

  it("gives every state one color only", () => {
    const colors = [
      "bg-status-on",
      "bg-destructive",
      "border-destructive",
      "bg-secondary",
    ];
    const expected = {
      on: "bg-status-on",
      off: "border-destructive",
      loading: "bg-secondary",
    } as const;

    for (const state of ["on", "off", "loading"] as const) {
      const dot = renderDot({ state });
      const present = colors.filter((color) => dot.classList.contains(color));
      expect(present).toEqual([expected[state]]);
      cleanup();
    }
  });

  it("pulses while the connection is starting", () => {
    const dot = renderDot({ state: "loading" });

    expect(dot).toHaveAttribute("data-status", "loading");
    expect(dot).toHaveClass("animate-ping");
    expect(renderDot({ state: "on" })).not.toHaveClass("animate-ping");
  });

  it("is a plain element, so no card border or shadow is drawn over the color", () => {
    const dot = renderDot({ state: "on" });

    expect(dot.tagName).toBe("SPAN");
    expect(dot).not.toHaveClass("surface-glass");
    expect(dot).toHaveClass("rounded-full");
  });

  it("is 12 pixels by default and 8 pixels in the small size", () => {
    expect(renderDot({ state: "on" })).toHaveClass("h-3", "w-3");
    expect(renderDot({ state: "on", size: "sm" })).toHaveClass("h-2", "w-2");
  });

  it("keeps its colors when the system forces colors, in every state", () => {
    for (const state of ["on", "off", "loading"] as const) {
      expect(renderDot({ state })).toHaveClass("forced-color-adjust-none");
      cleanup();
    }
  });

  it("is hidden from assistive technology, as the element it replaces was", () => {
    expect(renderDot({ state: "off" })).toHaveAttribute("aria-hidden", "true");
  });
});

describe("connectionState", () => {
  it("reports a connection that answers as on", () => {
    expect(connectionState(true)).toBe("on");
    expect(connectionState(true, false)).toBe("on");
  });

  it("reports a connection that does not answer as off", () => {
    expect(connectionState(false)).toBe("off");
    expect(connectionState(false, false)).toBe("off");
  });

  it("reports loading first, whatever the last known answer was", () => {
    expect(connectionState(true, true)).toBe("loading");
    expect(connectionState(false, true)).toBe("loading");
  });
});
