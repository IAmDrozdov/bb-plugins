import { expect, test } from "vitest";
import { findForms } from "../forms";

const FORM = "Pick one\n```questions\n[]\n```";

function setup(failures: Record<string, number>) {
  const reads: string[] = [];
  const warnings: string[] = [];
  const waits: number[] = [];
  const deps = {
    read: async (id: string) => {
      reads.push(id);
      if ((failures[id] ?? 0) > 0) {
        failures[id]! -= 1;
        throw new Error("fetch failed");
      }
      return id.startsWith("form") ? FORM : "Done.";
    },
    sleep: async (ms: number) => void waits.push(ms),
    warn: (text: string) => void warnings.push(text),
  };
  return { deps, reads, warnings, waits };
}

test("a reply that could not be read at first still counts", async () => {
  const { deps, waits, warnings } = setup({ "form-a": 2 });
  expect((await findForms(["form-a", "plain", "form-b"], deps)).sort()).toEqual(["form-a", "form-b"]);
  expect(waits).toEqual([300, 1_500]);
  expect(warnings).toEqual([]);
});

test("a reply that never comes is left out with a warning, and the others are still read", async () => {
  const { deps, reads, warnings } = setup({ gone: 9 });
  expect(await findForms(["gone", "form-a"], deps)).toEqual(["form-a"]);
  expect(reads.filter((id) => id === "gone")).toHaveLength(3);
  expect(warnings).toEqual(["could not read the last reply of gone: fetch failed"]);
});
