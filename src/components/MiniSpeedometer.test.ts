import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  headingToCardinal,
  MiniSpeedometer,
  speedToNeedleAngleDeg,
  speedToZoneColor,
} from "./MiniSpeedometer";

describe("MiniSpeedometer", () => {
  it("test_speed_to_needle_angle_clamps_bounds", () => {
    expect(speedToNeedleAngleDeg(0)).toBe(-120);
    expect(speedToNeedleAngleDeg(70)).toBe(0);
    expect(speedToNeedleAngleDeg(140)).toBe(120);
    expect(speedToNeedleAngleDeg(-10)).toBe(-120);
    expect(speedToNeedleAngleDeg(220)).toBe(120);
    expect(speedToNeedleAngleDeg(Number.NaN)).toBe(-120);
    expect(speedToNeedleAngleDeg(Number.POSITIVE_INFINITY)).toBe(-120);
  });

  it("test_speed_to_zone_color_matches_ribbon_thresholds", () => {
    expect(speedToZoneColor(0)).toBe("#f59e0b");
    expect(speedToZoneColor(14.9)).toBe("#f59e0b");
    expect(speedToZoneColor(15)).toBe("#10b981");
    expect(speedToZoneColor(44.9)).toBe("#10b981");
    expect(speedToZoneColor(45)).toBe("#ef4444");
    expect(speedToZoneColor(100)).toBe("#ef4444");
  });

  it("test_heading_to_cardinal_normalizes_angles", () => {
    expect(headingToCardinal(0)).toBe("N");
    expect(headingToCardinal(355)).toBe("N");
    expect(headingToCardinal(90)).toBe("E");
    expect(headingToCardinal(271)).toBe("W");
    expect(headingToCardinal(-90)).toBe("W");
    expect(headingToCardinal(405)).toBe("NE");
  });

  it("test_mini_speedometer_gps_lost_renders_dimmed_dash", () => {
    const lostHtml = renderToStaticMarkup(
      createElement(MiniSpeedometer, {
        speedKmh: 82,
        headingDeg: 271,
        hasGps: false,
      }),
    );
    expect(lostHtml).toContain(">--<");
    expect(lostHtml).not.toContain(">82<");
    expect(lostHtml).toContain("opacity-90");
    expect(lostHtml).toContain("NO GPS");
    expect(lostHtml).toContain("rotate(-120deg)");
    expect(lostHtml).toContain("transform-origin:60px 62px");
    expect(lostHtml).toContain("transform-box:view-box");
    expect(lostHtml).not.toContain('transform="rotate(');

    const okHtml = renderToStaticMarkup(
      createElement(MiniSpeedometer, {
        speedKmh: 74,
        headingDeg: 271,
        hasGps: true,
      }),
    );
    expect(okHtml).toContain(">74<");
    expect(okHtml).toContain("271° W");
    expect(okHtml).toContain("opacity-100");
  });
});
