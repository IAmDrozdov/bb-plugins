// Host entry: reads a background task's output on the machine the thread runs on.
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { agentTranscriptFile, claudeRoots, commandOutputFile, readAgentChunk, readCommandChunk, type Roots } from "./files";
import { readFlowFiles } from "./flow-files";
import { hostContract } from "./host-contract";

let roots: Promise<Roots> | null = null;
const getRoots = () => (roots ??= claudeRoots());

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async readCommandOutput({ path, familyId, cursor }) {
      const file = await commandOutputFile(path, familyId, await getRoots());
      if (file.status === "refused") throw new Error(`Refused to read ${path}: ${file.reason}`);
      if (file.status === "missing") return { found: false, text: "", cursor: 0, reset: true, skippedBytes: 0 };
      return readCommandChunk(file.path, cursor);
    },
    async readAgentTranscript({ path, sessionId, familyId, cursor }) {
      const file = await agentTranscriptFile({ path, sessionId, familyId }, await getRoots());
      if (file.status === "refused") throw new Error(`Refused to read the transcript of agent ${familyId}: ${file.reason}`);
      if (file.status === "missing") {
        return { found: false, prompt: null, steps: [], cursor: { offset: 0, skipPartial: false }, reset: true, skippedBytes: 0 };
      }
      return readAgentChunk(file.path, cursor);
    },
    readFlowFiles: ({ paths, wants }) => readFlowFiles(paths, wants),
  },
});
