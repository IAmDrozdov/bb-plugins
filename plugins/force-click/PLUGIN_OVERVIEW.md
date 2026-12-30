Press on a thread in the sidebar until the trackpad clicks a second time, and the thread's menu opens under the pointer. It is the menu you get from a right click or from •••. An ordinary click opens the thread as before.

## Requirements

- A Mac with a Force Touch trackpad that runs the bb server itself, with **Force Click** switched on in System Settings → Trackpad.
- Xcode Command Line Tools: the plugin builds a small helper from its own source once.
- The **Input Monitoring** permission for bb.

## Read this before you give the permission

macOS gives Input Monitoring to bb as a whole. Everything bb starts, the commands of your agents too, could then listen to the keyboard. The plugin's helper asks macOS for trackpad gestures only: no keys and no typed text. If the wider permission is too much for you, do without this plugin.

## How it works

A web page cannot see how hard the trackpad is pressed. The helper listens for the second click and tells the open bb pages that it happened, without any data. The page that holds a thread row down opens its menu. A press on a button, a drag and a press with Control held stay what they are.

On other systems the plugin does nothing.
