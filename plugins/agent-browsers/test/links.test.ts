import { describe, expect, it } from "vitest";
import { parseLinks } from "../browsers";
import { foldersOf, isInside, isSite, ownerOf } from "../links";

describe("whose link it is", () => {
  const lists = { work: ["github.com/acme", "acme.test", "https://docs.acme.example/team/"], personal: ["github.com", "me.acme.test"] };
  it("takes the longest address that covers the link", () => {
    expect(ownerOf("https://github.com/acme/mono/pull/7", lists)).toBe("work");
    expect(ownerOf("https://github.com/acme-fan/mono", lists)).toBe("personal");
    expect(ownerOf("https://wiki.acme.test/x", lists)).toBe("work");
    expect(ownerOf("https://me.acme.test/", lists)).toBe("personal");
    expect(ownerOf("https://docs.acme.example/team/1", lists)).toBe("work");
    expect(ownerOf("https://docs.acme.example/other", lists)).toBeNull();
    expect(ownerOf("https://notgithub.com/acme", lists)).toBeNull();
  });
  it("measures an address without its scheme and its last slash", () => {
    expect(ownerOf("https://github.com/me/repo", { work: ["https://github.com/"], personal: ["github.com/me"] })).toBe("personal");
  });
  it("reads the settings", () => {
    expect(parseLinks('{"work":["github.com/acme"]}')).toEqual({ work: ["github.com/acme"], personal: [] });
    for (const bad of ["", "[]", '{"home":[]}', '{"work":[1]}']) expect(parseLinks(bad)).toBeNull();
    expect(foldersOf(" ~/work/, /srv/app\n~", "/Users/me")).toEqual(["/Users/me/work", "/srv/app", "/Users/me"]);
    expect([isInside("/Users/me/work/mono", ["/Users/me/work"]), isInside("/Users/me/workshop", ["/Users/me/work"])]).toEqual([true, false]);
  });
});

it("leaves bb itself, this computer and this network to bb's own browser", () => {
  const here = "https://bb.acme.test";
  for (const link of ["https://github.com/acme", "http://172.15.0.1/", "https://acme.test/a#b"]) expect(isSite(link, here), link).toBe(true);
  for (const link of ["https://bb.acme.test/threads/1", "http://localhost:3000/", "http://127.0.0.1:5173", "http://192.168.1.4/", "http://172.20.0.2/", "http://nas/", "http://nas.local/", "http://[::1]/", "https://p-1.getbb.app/", "mailto:a@acme.test", "file:///etc/hosts", "not a link"])
    expect(isSite(link, here), link).toBe(false);
});
