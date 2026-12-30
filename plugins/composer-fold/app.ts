// Composer Fold: the message field of a chat is folded until the user is in it.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { foldFields } from "./fold";

export default definePluginApp((app) => {
  app.contentScripts.register({ id: "fold", mount: foldFields });
});
