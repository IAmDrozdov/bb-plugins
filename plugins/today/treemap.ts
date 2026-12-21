// A squarified treemap: rectangles close to squares, areas in proportion to the values.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Lays `values` (largest first) into `width` × `height`; the result keeps their order. */
export function squarify(values: number[], width: number, height: number): Rect[] {
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (total <= 0 || width <= 0 || height <= 0) return values.map(() => ({ x: 0, y: 0, width: 0, height: 0 }));
  const scale = (width * height) / total;
  const areas = values.map((value) => Math.max(0, value) * scale);
  const rects: Rect[] = [];
  let box = { x: 0, y: 0, width, height };
  let row: number[] = [];

  const worst = (line: number[], side: number) => {
    const sum = line.reduce((all, area) => all + area, 0);
    if (sum === 0) return Infinity;
    const max = Math.max(...line);
    const min = Math.min(...line);
    return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
  };
  const place = (line: number[]) => {
    const sum = line.reduce((all, area) => all + area, 0);
    const wide = box.width >= box.height;
    const thickness = sum / (wide ? box.height : box.width) || 0;
    let offset = 0;
    for (const area of line) {
      const length = thickness > 0 ? area / thickness : 0;
      rects.push(
        wide
          ? { x: box.x, y: box.y + offset, width: thickness, height: length }
          : { x: box.x + offset, y: box.y, width: length, height: thickness },
      );
      offset += length;
    }
    box = wide
      ? { x: box.x + thickness, y: box.y, width: box.width - thickness, height: box.height }
      : { x: box.x, y: box.y + thickness, width: box.width, height: box.height - thickness };
  };

  for (const area of areas) {
    const side = Math.min(box.width, box.height);
    if (row.length === 0 || worst([...row, area], side) <= worst(row, side)) row.push(area);
    else {
      place(row);
      row = [area];
    }
  }
  if (row.length > 0) place(row);
  return rects;
}
