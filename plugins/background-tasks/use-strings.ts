// The words of the interface in the language from the plugin's settings.
import { useSettings } from "@get-bb/plugin-sdk/app";
import { stringsFor } from "./strings";

export const useStrings = () => stringsFor(useSettings().values?.language);
