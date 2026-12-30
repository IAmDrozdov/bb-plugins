import { appendFile, mkdir, mkdtemp, realpath, symlink, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { expandPath, isSecret, readFlowFiles, WHOLE_MAX } from "../flow-files";

let base: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "bbt-flow-")));
});

describe("readFlowFiles", () => {
  it("tells what each path holds, and keeps the order", async () => {
    await writeFile(join(base, "a.log"), "one\n");
    await writeFile(join(base, "shot.png"), Buffer.from([137, 80, 0, 1]));
    await mkdir(join(base, "folder"));
    const { facts } = await readFlowFiles([join(base, "a.log"), null, join(base, "gone.log"), join(base, "shot.png"), join(base, "folder"), "relative.log"], []);
    expect(facts.map((fact) => fact?.status ?? null)).toEqual(["text", null, "missing", "binary", "other", "missing"]);
    expect(facts[0]).toMatchObject({ path: join(base, "a.log"), size: 4 });
  });

  it("follows a growing log from the cursor", async () => {
    const log = join(base, "a.log");
    await writeFile(log, "one\n");
    const first = await readFlowFiles([log], [{ mode: "tail", file: 0, cursor: null }]);
    expect(first.texts).toEqual([{ mode: "tail", file: 0, chunk: { found: true, text: "one\n", cursor: 4, reset: true, skippedBytes: 0 } }]);
    await appendFile(log, "two\n");
    const next = await readFlowFiles([log], [{ mode: "tail", file: 0, cursor: 4 }]);
    expect(next.texts[0]).toMatchObject({ chunk: { text: "two\n", cursor: 8, reset: false } });
  });

  it("sends a source once per version, from its start", async () => {
    const script = join(base, "a.sh");
    await writeFile(script, "echo 1\n");
    const { texts } = await readFlowFiles([script], [{ mode: "whole", file: 0, version: null }]);
    expect(texts[0]).toMatchObject({ mode: "whole", text: "echo 1\n", truncated: false });
    const version = (texts[0] as { version: string }).version;
    expect((await readFlowFiles([script], [{ mode: "whole", file: 0, version }])).texts).toEqual([]);
    await writeFile(script, "x".repeat(WHOLE_MAX + 10));
    await utimes(script, new Date(), new Date(Date.now() + 5000));
    expect((await readFlowFiles([script], [{ mode: "whole", file: 0, version }])).texts[0]).toMatchObject({ truncated: true });
  });

  it("never reads a script named after the keys it holds", async () => {
    const script = join(base, "secrets.sh");
    await writeFile(script, "export KEY=1\n");
    const { facts, texts } = await readFlowFiles([script], [{ mode: "whole", file: 0, version: null }]);
    expect([facts[0]!.status, texts]).toEqual(["hidden", []]);
  });

  it("never reads a secret, also behind a link with a plain name", async () => {
    await writeFile(join(base, ".env"), "KEY=1");
    await symlink(join(base, ".env"), join(base, "plain.txt"));
    const result = await readFlowFiles([join(base, ".env"), join(base, "plain.txt")], [0, 1].map((file) => ({ mode: "tail" as const, file, cursor: null })));
    expect(result.facts.map((fact) => fact!.status)).toEqual(["hidden", "hidden"]);
    expect(result.texts).toEqual([]);
  });
});

describe("paths", () => {
  it("knows secrets by name and folder, and code about them apart", () => {
    for (const path of ["/a/.env", "/a/.env.local", "/a/prod.tfvars", "/h/.ssh/config", "/a/cookies-admin.txt", "/a/api_key.txt", "/a/server.pem", "/a/credentials.json", "/a/.envrc", "/a/.htpasswd", "/a/passwords.md", "/h/.config/gh/hosts.yml", "/h/.docker/config.json", "/h/.zsh_history", "/a/.git/config", "/a/x.tfstate.backup", "/a/AuthKey.p8", "/h/.claude.json", "/a/.mcp.json", "/h/.gitconfig", "/h/.zshrc", "/h/.bash_profile", "/a/.claude/settings.local.json", "/a/service-account.json", "/a/gcp-key.json", "/a/config/database.yml", "/a/wrangler.toml", "/h/.bb/access-signing-key"]) expect(isSecret(path), path).toBe(true);
    for (const path of ["/a/tokenizer_check.py", "/a/bench.log", "/a/environment.yaml", "/a/tokenizer.json", "/a/keys.md", "/a/token-count.html", "/a/config.json", "/a/settings.json", "/a/keyboard.json", "/h/.bb/bb.db.txt", "/a/monkey.json"]) expect(isSecret(path), path).toBe(false);
  });

  it("keeps a script that holds secrets unread, and shows one that works on them", () => {
    for (const name of ["secrets.sh", "credentials.py", "secrets.prod.sh", "prod-secrets.sh", "aws_credentials.py", "api-keys.ts", "secret_key.py", "PASSWORDS.rb", "tokens.sh", "cookies-2.js", "secrets.local.ts", "secrets.env.sh", "secrets.old.sh", "load-secrets.sh", "awsCredentials.py"]) expect(isSecret(`/a/${name}`), name).toBe(true);
    for (const name of ["token-usage.ts", "check-secrets.sh", "check_secrets_test.go", "rotate-api-keys.py", "count_tokens.py", "test_credentials.py", "secrets.test.ts", "secret-scan.sh", "tokenizer.py", "keys.ts", "design-tokens.ts", "tokens.css", "checkSecrets.ts"]) expect(isSecret(`/a/${name}`), name).toBe(false);
  });

  it("fills in the machine's own folders and refuses anything relative", () => {
    expect(expandPath("$HOME/work/a.log")).toBe(join(homedir(), "work/a.log"));
    expect(expandPath("$TMPDIR/a.log", "/h", "/t/")).toBe("/t/a.log");
    expect(expandPath("$HOMEWORK/a.log")).toBeNull();
    expect(expandPath("/a/../etc/passwd")).toBeNull();
  });
});
