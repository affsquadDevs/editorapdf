/** Millimetres to PDF points (1 pt = 1/72 inch). */
export const MM_TO_PT = 72 / 25.4;
/** PDF points to millimetres. */
export const PT_TO_MM = 25.4 / 72;

export type LengthUnit = 'mm' | 'pt';

/** Converts a length typed by the user in `unit` to points. */
export function toPoints(value: number, unit: LengthUnit): number {
  return unit === 'mm' ? value * MM_TO_PT : value;
}

/** Converts points to `unit`, rounded to one decimal (for messages and labels). */
export function fromPoints(value: number, unit: LengthUnit): number {
  const v = unit === 'mm' ? value * PT_TO_MM : value;
  return Math.round(v * 10) / 10;
}

/**
 * Parses a length typed into a number input. Empty input counts as 0 (the inputs start empty
 * after a reset); anything that is not a finite number yields NaN so the caller can reject it.
 */
export function parseLengthInput(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined) return 0;
  const text = String(raw).trim().replace(',', '.');
  if (text === '') return 0;
  const n = Number(text);
  return Number.isFinite(n) ? n : NaN;
}
