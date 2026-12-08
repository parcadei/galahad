export function finite(x: number): number {
  if (!Number.isFinite(x)) throw new RangeError("Expected a finite number");
  return x;
}
export function nonnegative(x: number): number {
  if (finite(x) < 0) throw new RangeError("Expected a nonnegative number");
  return x;
}
export function probability(p: number): number {
  if (nonnegative(p) > 1) throw new RangeError("Expected a probability");
  return p;
}
export function interior(p: number): number {
  if (!(probability(p) > 0 && p < 1))
    throw new RangeError("Expected an interior probability");
  return p;
}
