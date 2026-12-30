import { expect, test } from "vitest";
import { maskSecrets } from "./secrets";

test("a secret is hidden with its phrase, the rest of the request stays", () => {
  for (const [text, masked] of [
    ["Log in with password: abc123, then fix the form", "Log in with password: …, then fix the form"],
    ["password: swordfish and check the page", "password: …"],
    ["The password is hunter2. Check the page", "The password is …. Check the page"],
    ["password for the admin account is hunter2, add tests", "password for the admin account is …, add tests"],
    ['Set password="two words" and restart', "Set password=… and restart"],
    ["DB_PASSWORD=qwerty npm test", "DB_PASSWORD=… npm test"],
    ['{"access_token": "abcdef", "user": "me"}', '{"access_token": …, "user": "me"}'],
    ["access_token: abcdef\nuser: me", "access_token: …\nuser: me"],
    ["run it with --token abcdef --verbose", "run it with --token … --verbose"],
    ["api key: abcdef for the test stand", "api key: …"],
    ["token password: abc123 now", "token password: …"],
    ["curl -H 'Authorization: Bearer abc.def' /me", "curl -H 'Authorization: …' /me"],
    ["Send Bearer abcdef in the header", "Send Bearer … in the header"],
    ["Authorization: Basic dXNlcjpwYXNz then retry", "Authorization: … then retry"],
    ["Use sk-test-12345678 for the call", "Use … for the call"],
    ["Use AKIAABCDEFGHIJKLMNOP for the call", "Use … for the call"],
    // In two parts, or the secret scanner of the repository takes it for a real one.
    ["Open postgres:/" + "/me:pass@db/shop and count rows", "Open … and count rows"],
    ["Key\n-----BEGIN PRIVATE KEY-----\nabc\ndef\n-----END PRIVATE KEY-----\nand deploy", "Key\n…\nand deploy"],
    ["Пароль: abc123, потом почини форму", "Пароль: …, потом почини форму"],
    ["Пароль от базы abc123, проверь импорт", "Пароль от базы …, проверь импорт"],
    ["Возьми токен abc123def и проверь вход", "Возьми токен … и проверь вход"],
    ["secret key: hunter2", "secret key: …"],
    ["Secret key = hunter2", "Secret key = …"],
    ["passwords: hunter2, swordfish\nthen deploy", "passwords: …\nthen deploy"],
    ["PASSWORDS=hunter2", "PASSWORDS=…"],
    ["tokens: abcdef", "tokens: …"],
    ["api keys: abcdef, ghijkl", "api keys: …"],
    ["password for user1: hunter2", "password for user1: …"],
    ["password for me@example.com is hunter2", "password for me@example.com is …"],
    ["password for me@example.com: swordfish", "password for me@example.com: …"],
    ["password (staging): swordfish", "password (staging): …"],
    ["Authorization: abcdef", "Authorization: …"],
    ["password: ab'cd9#Kx", "password: …"],
    ["password: 'ab'cd'", "password: …"],
    ["passphrase: correct horse battery staple", "passphrase: …"],
    ["pass: hunter2", "pass: …"],
    ["DB_PASS=qwerty npm test", "DB_PASS=… npm test"],
    ["credentials: admin / hunter2", "credentials: …"],
    ["curl -u admin:hunter2 /me", "curl -u … /me"],
    ["mysql -u root -phunter2 shop", "mysql -u root -p… shop"],
    ["key: abc123def456", "key: …"],
    ["ключ: abc123def456", "ключ: …"],
    ["Пароль: солнышко", "Пароль: …"],
    ["env DB_PASSWORD='a b' run", "env DB_PASSWORD=… run"],
    ["Cookie: session=abcdef", "Cookie: …"],
    ["sign in with basic admin:hunter2 now", "sign in with basic … now"],
    ["pw: swordfish", "pw: …"],
    ["**Password**: swordfish", "**Password**: …"],
    ["Пароль админа: qwerty", "Пароль админа: …"],
    ["Пароль базы данных: qwerty", "Пароль базы данных: …"],
    ["API-ключ: abcdef", "API-ключ: …"],
    ["секретный ключ: abcdef", "секретный ключ: …"],
    ["ключ доступа: abcdef", "ключ доступа: …"],
    ["sshpass -p hunter2 ssh me", "sshpass -p … ssh me"],
    ["password hunter2 and token: abcdef", "password … and token: …"],
    ["the password you know: hunter2", "the password you know: …"],
    ["password is 12345678, try it", "password is …, try it"],
  ])
    expect(maskSecrets(text)).toBe(masked);
});

test("ordinary sentences about tokens and passwords stay whole", () => {
  for (const text of [
    "Add a token refresh to the login form and keep the password field",
    "Fix the token: it expires too early",
    "Token: refresh it on the server",
    "Password: add a strength meter to the form",
    "The token is 15 minutes old, the password is 8 characters long",
    "Show a warning when the password is wrong and the token expired",
    "Stay under the limit of 4096 tokens, the bearer token goes in the header",
    "Store the token base64 encoded, use Bearer authentication",
    "type Login = { password: string; token: string }",
    "Rename token.test.ts and check the secret santa page",
    "Обнови токен при входе и сделай форму смены пароля",
    "Пароль: добавить поле на форму входа",
    "The reset-password page is broken, the csrf-token too",
    "Write basic e2e tests and a basic useState hook",
    "Call login({ token: null, password: undefined }) and set key=value",
    "Смена пароля: письмо не приходит",
    "Press the key: Enter opens the row",
    "All tests pass, the key file is plugins/background-tasks/flow-files.ts",
    "Edit plugins/background-tasks/flow-files.ts and run mkdir -p out",
  ])
    expect(maskSecrets(text)).toBe(text);
});

test("masking stays linear on hostile text", () => {
  const begin = performance.now();
  for (const text of ["a".repeat(100_000), "token ".repeat(15_000), "password: ".repeat(10_000), "-".repeat(100_000), "token" + " ".repeat(100_000), "парол".repeat(20_000), "token:".repeat(15_000), "token: it ".repeat(10_000), "password: a" + ":".repeat(50_000), "password for ".repeat(7_500), "mysql ".repeat(15_000), "key: a ".repeat(12_500)])
    maskSecrets(text);
  expect(performance.now() - begin).toBeLessThan(1500);
});
