export function swapSyncIdOrder(
  ids: string[],
  index: number,
  direction: -1 | 1
): string[] | null {
  const target = index + direction;
  if (index < 0 || target < 0 || target >= ids.length) return null;
  const copy = [...ids];
  const tmp = copy[index];
  copy[index] = copy[target];
  copy[target] = tmp;
  return copy;
}
