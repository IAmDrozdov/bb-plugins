import { expect, test } from "vitest";
import { closableApps, findGame, manifestName, parseContainers, parseProcesses, parseStats, plainGameName } from "../levers";

const START = "Mon Jan  5 10:00:00 2026";
const STEAM = "/Users/me/Library/Application Support/Steam";
const rows = (list: [number, string][]) => parseProcesses(list.map(([pid, comm]) => `  ${pid} ${START} ${comm}`).join("\n"));

test("a game is told by its folder, with all its processes, and Steam's own helpers are not one", () => {
  const list = rows([
    [10, `${STEAM}/steamapps/common/Steamworks Shared/tool`],
    [11, `${STEAM}/Steam.AppBundle/Steam/Contents/MacOS/steam_osx`],
    [12, `${STEAM}/steamapps/common/acme quest/bin/quest.app/Contents/MacOS/quest`],
    [13, `${STEAM}/steamapps/common/acme quest/bin/crash-reporter`],
  ]);
  const found = findGame(list, ["/steamapps/common/"])!;
  expect(found.pids).toEqual([12, 13]);
  expect(found.steam).toEqual({ root: `${STEAM}/steamapps`, folder: "acme quest" });
  expect(plainGameName(found)).toBe("acme quest");
  expect(findGame(list.slice(0, 2), ["/steamapps/common/"])).toBeNull();
});

test("a game from another folder is called after its app", () => {
  const found = findGame(rows([[5, "/Applications/Acme Chess.app/Contents/MacOS/chess"]]), ["/Acme Chess.app/"])!;
  expect([plainGameName(found), found.steam]).toEqual(["Acme Chess", null]);
});

test("the manifest names a game only for its own folder", () => {
  const text = `"AppState"\n{\n\t"appid"\t\t"1"\n\t"name"\t\t"Acme Quest"\n\t"installdir"\t\t"acme quest"\n}`;
  expect([manifestName(text, "Acme Quest"), manifestName(text, "other")]).toEqual(["Acme Quest", null]);
});

test("offers apps with a window and Docker, never bb, Finder, a terminal or the game", () => {
  const app = (id: string, name: string, path: string, policy = 0) => [id, name, path, policy];
  const listed = [
    app("dev.bb.desktop", "bb", "/Applications/bb.app"),
    app("com.apple.finder", "Finder", "/System/Library/CoreServices/Finder.app"),
    app("com.apple.Terminal", "Terminal", "/System/Applications/Utilities/Terminal.app"),
    app("com.acme.chat", "Chat", "/Applications/Chat.app"),
    app("com.acme.quest", "Quest", `${STEAM}/steamapps/common/quest/quest.app`),
    app("com.acme.agent", "Agent", "/Applications/Agent.app", 1),
    app("com.docker.docker", "Docker", "/Applications/Docker.app", 1),
    app("bad id;rm", "Bad", "/Applications/Bad.app"),
  ];
  const running = rows([[1, "/Applications/Chat.app/Contents/MacOS/Chat"], [2, "/Applications/Chat.app/Contents/Frameworks/Helper"], [3, "/Applications/Docker.app/Contents/MacOS/com.docker.backend"], [4, "/Applications/Chat.apple/x"], [5, "/Applications/Bad.app/x"]]);
  expect(closableApps(JSON.stringify(listed), running, { bb: "/Applications/bb.app", folders: ["/steamapps/common/"] })).toEqual([
    { id: "com.acme.chat", name: "Chat", pids: [1, 2] },
    { id: "com.docker.docker", name: "Docker", pids: [3] },
  ]);
  expect(closableApps("not json", running, { bb: null, folders: [] })).toEqual([]);
});

test("reads containers with what they take", () => {
  const id = "a".repeat(64);
  const stats = parseStats(`${id}\t12.50%\t1.5GiB / 8GiB\nbroken`);
  expect(parseContainers(`${id}\ttask101-pg\t\t\n${"b".repeat(64)}\tshop-db-1\tshop\t/Users/me/shop\nWARNING: x`, stats)).toEqual([
    { id, name: "task101-pg", project: null, folder: null, cpu: 12.5, mem: 1.5 * 1024 ** 3 },
    { id: "b".repeat(64), name: "shop-db-1", project: "shop", folder: "/Users/me/shop", cpu: 0, mem: 0 },
  ]);
});
