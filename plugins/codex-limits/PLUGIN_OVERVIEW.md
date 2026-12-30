A ChatGPT plan gives Codex a five-hour and a weekly window. When one of them is used up, Codex can answer "Your workspace is out of credits. Add credits to continue." bb then takes it for a missing payment, and the thread stays failed, although the window opens again by itself.

## What you get

- In place of the error, the chat says which limit is used up and when it opens.
- After the reset the thread goes on by itself. The retry is an ordinary queued message above the message field, so you can see it, send it now or cancel it.
- When Codex really asks for money, bb's own message stays and nothing is repeated.

The plugin buys nothing and switches nothing on.

## Limits

- bb's Provider retry plugin does the waiting and has to be on. It waits up to 6 hours, so a weekly limit further away is not retried: the note then says to continue the thread yourself. `bb plugin config provider-retry set maximumWait "No limit"` lifts that.
- A thread that is open in the ChatGPT app at the time of the reset does not go on. Close it there and press Continue.
- The note is in English or Russian.
