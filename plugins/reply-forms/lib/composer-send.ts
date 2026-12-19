// Sends a text through the thread's composer and puts back what the user was typing.
import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";

export type SendComposer = Pick<PluginComposerApi, "isEmpty" | "isSubmittingBlocked" | "draft" | "replace" | "submit">;

const READY_STEP_MS = 16;
const READY_TIMEOUT_MS = 2000;

/** bb checks a submit against the composer's last render, so a text just put in is not seen until the next one. */
async function rendered(composer: SendComposer, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  do {
    await new Promise((resolve) => setTimeout(resolve, READY_STEP_MS));
  } while (composer.isSubmittingBlocked && Date.now() < deadline);
}

/** Past the timeout it submits anyway: the composer is blocked for a reason of its own, and bb's error names it. */
export async function sendThroughComposer(
  composer: SendComposer,
  text: string,
  timeoutMs = READY_TIMEOUT_MS,
): Promise<void> {
  const { draft, isEmpty } = composer;
  let sent = false;
  composer.replace({ text, mentions: [], attachments: [] });
  try {
    await rendered(composer, timeoutMs);
    await composer.submit();
    sent = true;
  } finally {
    if (!sent || !isEmpty) composer.replace(draft);
  }
}
