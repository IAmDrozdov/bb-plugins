// Gives one file to one device of the local network, at an address nobody can guess, until it is closed.
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pipeline } from "node:stream";
import { mediaPart, type MediaFile } from "../media.ts";

/** `asked` tells whether the device has come for the file: a firewall in between looks like a file it cannot play. */
export type Share = { url: string; asked: () => boolean; close: () => void };

const plain = (address: string | undefined) => (address ?? "").replace(/^::ffff:/, "");

/** `host` is this machine's address in the device's network, `only` the device's own. */
export async function shareFile(file: MediaFile, { host, only }: { host: string; only: string }): Promise<Share> {
  const address = `/${randomBytes(24).toString("hex")}${path.extname(file.path).toLowerCase()}`;
  let asked = false;
  const server = createServer((request, response) => {
    const known = plain(request.socket.remoteAddress) === plain(only) && request.url === address;
    if (!known || (request.method !== "GET" && request.method !== "HEAD")) {
      response.writeHead(404).end();
      return;
    }
    asked = true;
    const { status, headers, start, end } = mediaPart(file, request.headers.range);
    response.writeHead(status, { ...headers, "access-control-allow-origin": "*" });
    if (request.method === "HEAD" || status === 416) {
      response.end();
      return;
    }
    // A TV drops a request whenever it seeks: a broken pipe is not an error here.
    pipeline(createReadStream(file.path, { start, end }), response, () => undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, plain(host), resolve);
  });
  server.on("error", () => undefined);
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${plain(host)}:${port}${address}`,
    asked: () => asked,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
