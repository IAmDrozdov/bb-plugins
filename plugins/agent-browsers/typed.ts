// Turns the edits of an ordinary text field into keys: this way autocorrect, paste and a phone keyboard all work.

/** What was typed into a field between two looks at it: how many characters to erase at the end, and what to add. */
export function typedBetween(before: string, after: string): { erase: number; text: string } {
  const [old, now] = [[...before], [...after]];
  let same = 0;
  while (same < old.length && same < now.length && old[same] === now[same]) same++;
  return { erase: old.length - same, text: now.slice(same).join("") };
}
