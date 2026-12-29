// Tells the open pages of bb when the trackpad of this Mac is pressed to its second click.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { FORCE } from "./channel";
import { buildHelper, listen } from "./trackpad";

export default function plugin(bb: BbPluginApi) {
  if (process.platform !== "darwin") {
    bb.log.info("No Force Touch trackpad here: the plugin does nothing.");
    return;
  }
  bb.background.service("trackpad", {
    async start(signal) {
      const program = await buildHelper(await bb.storage.experimental_directory(), signal);
      if (program !== null) await listen(program, () => bb.realtime.publish(FORCE, null), signal);
    },
  });
}
