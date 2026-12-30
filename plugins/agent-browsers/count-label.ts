// «3 дела для тебя»: the count with the right Russian ending.
export function countLabel(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  const word = tens > 10 && tens < 15 ? "дел" : ones === 1 ? "дело" : ones > 1 && ones < 5 ? "дела" : "дел";
  return `${count} ${word} для тебя`;
}
