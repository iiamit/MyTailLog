/** j/k row navigation (03 §8): the row index a key moves to, clamped to the list. -1 when there are no rows. */
export function nextRowIndex(current: number, count: number, key: string): number {
  if (count <= 0) return -1;
  if (key === "j") return current < 0 ? 0 : Math.min(current + 1, count - 1);
  if (key === "k") return current < 0 ? 0 : Math.max(current - 1, 0);
  return current;
}
