// Conversion helpers are duplicated in client/src/lib/unit-conversion.ts for
// their respective build contexts. Keep the shared conversion constants in
// sync with any future changes to the conversion behavior.

import { FEET_PER_METER, METERS_PER_FOOT } from "../shared/unit-conversion";

export type UnitType = "feet" | "meters";

export function toDisplayUnit(feetValue: number, unit: UnitType): number {
  if (unit === "meters") {
    return Math.round(feetValue * METERS_PER_FOOT);
  }
  return feetValue;
}

export function toBaseFeet(displayValue: number, unit: UnitType): number {
  if (unit === "meters") {
    return Math.round(displayValue * FEET_PER_METER);
  }
  return displayValue;
}

export function unitLabel(unit: UnitType): string {
  return unit === "meters" ? "m" : "ft";
}

export function unitLabelFull(unit: UnitType): string {
  return unit === "meters" ? "meters" : "feet";
}
