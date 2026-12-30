// Reads the last replies of threads and tells which hold a form.
import { hasQuestions } from "./questions";

const AT_ONCE = 8;
const RETRY_MS = [300, 1_500];

export interface FormsDeps {
  read: (threadId: string) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  warn: (text: string) => void;
}

/** A failed read is tried again: the page remembers the answer until the thread's next turn. */
export async function findForms(threadIds: string[], { read, sleep, warn }: FormsDeps): Promise<string[]> {
  const found: string[] = [];
  const queue = [...threadIds];
  const holdsForm = async (id: string) => {
    for (const wait of RETRY_MS) {
      try {
        return hasQuestions(await read(id));
      } catch {
        await sleep(wait);
      }
    }
    return hasQuestions(await read(id));
  };
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      try {
        if (await holdsForm(id)) found.push(id);
      } catch (error) {
        warn(`could not read the last reply of ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return found;
}
