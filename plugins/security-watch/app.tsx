// The frontend: the audit's runs inside bb's Automations page, and the plugin's settings section.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { RunsOverlay } from "./runs-overlay";
import { SettingsSection } from "./settings-view";

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "runs", component: RunsOverlay });
  app.slots.settingsSection({ id: "targets", title: "Что проверять", component: SettingsSection });
});
