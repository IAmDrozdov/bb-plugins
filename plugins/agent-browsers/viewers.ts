// A page has one size, so a tab is on one screen at a time: the last one that asked for it.
export interface Viewer {
  /** Its tab, and whether another viewer has that tab now. */
  at: () => { tab: string | null; away: boolean };
  /** Lets the tab go. Resolves when Chrome has forgotten this viewer's size. */
  giveWay: () => Promise<void>;
  comeBack: () => Promise<void>;
}

export function createViewers() {
  const all = new Set<Viewer>();
  return {
    join: (viewer: Viewer) => void all.add(viewer),
    claim: async (tab: string, own: Viewer): Promise<void> => {
      await Promise.all([...all].filter((other) => other !== own && other.at().tab === tab && !other.at().away).map((other) => other.giveWay()));
    },
    /** The tab goes back to the viewer who had it before. */
    async leave(viewer: Viewer): Promise<void> {
      if (!all.delete(viewer)) return;
      const { tab, away } = viewer.at();
      if (tab === null || away) return;
      await viewer.giveWay();
      await [...all].filter((other) => other.at().tab === tab && other.at().away).at(-1)?.comeBack();
    },
  };
}
export type Viewers = ReturnType<typeof createViewers>;
