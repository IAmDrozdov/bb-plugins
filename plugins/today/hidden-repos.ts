// Repositories the user hid from the pull request list.
import type { PluginKvStorage } from "@get-bb/plugin-sdk";
import { z } from "zod";

const KEY = "prs.hiddenRepos";

export interface HiddenRepos {
  /** `owner/name` of every hidden repository, sorted. */
  list(): Promise<string[]>;
  set(repo: string, hidden: boolean): Promise<string[]>;
}

export function createHiddenRepos(kv: PluginKvStorage, changed: () => void): HiddenRepos {
  // One write at a time: two quick clicks must not overwrite each other.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  async function read(): Promise<string[]> {
    const stored = z.array(z.string()).safeParse(await kv.get(KEY));
    return stored.success ? stored.data : [];
  }

  return {
    list: () => inTurn(read),
    set: (repo, hidden) =>
      inTurn(async () => {
        const rest = (await read()).filter((name) => name !== repo);
        const next = (hidden ? [...rest, repo] : rest).sort();
        await kv.set(KEY, next);
        changed();
        return next;
      }),
  };
}
