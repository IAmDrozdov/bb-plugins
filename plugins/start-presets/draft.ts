// Puts a preset's command in front of what the user already typed.
interface Range {
  from: number;
  to: number;
}

/** Length of the command to replace: the one applied last, else any leading slash command. */
function commandLength(text: string, lastApplied: string): number {
  if (lastApplied !== "" && text.startsWith(lastApplied)) {
    const after = /^(?:\s+|$)/.exec(text.slice(lastApplied.length));
    if (after !== null) return lastApplied.length + after[0].length;
  }
  return /^\s*\/[\w:-]+(?:\s+|$)/.exec(text)?.[0].length ?? 0;
}

export function applyCommand<M extends Range>(
  draft: { text: string; mentions: readonly M[] },
  command: string,
  lastApplied: string,
): { text: string; mentions: M[] } {
  const cut = commandLength(draft.text, lastApplied);
  const prefix = command === "" ? "" : `${command} `;
  const shift = prefix.length - cut;
  return {
    text: prefix + draft.text.slice(cut),
    mentions: draft.mentions
      .filter((mention) => mention.from >= cut)
      .map((mention) => ({ ...mention, from: mention.from + shift, to: mention.to + shift })),
  };
}
