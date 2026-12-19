// Where the dots of one cluster go: always exactly as many dots as there are threads.
export interface Cluster {
  width: number;
  radius: number;
  at: [x: number, y: number][];
}

/** Dots per column for small counts, picked so that each number has a shape of its own. */
const COLUMNS: Record<number, number[]> = { 1: [1], 2: [1, 1], 3: [1, 2], 4: [2, 2], 5: [2, 1, 2], 6: [2, 2, 2], 7: [2, 3, 2], 8: [3, 2, 3] };
const MIDDLE = 7;

export function clusterOf(count: number): Cluster {
  const columns = COLUMNS[count] ?? Array.from({ length: Math.ceil(count / 3) }, (_, index) => Math.min(3, count - index * 3));
  const radius = count === 1 ? 3.5 : count <= 4 ? 2.6 : 1.9;
  const step = radius * 2 + 0.8;
  return {
    width: radius * 2 + step * (columns.length - 1),
    radius,
    at: columns.flatMap((size, column) =>
      Array.from({ length: size }, (_, row): [number, number] => [radius + step * column, MIDDLE + step * (row - (size - 1) / 2)]),
    ),
  };
}
