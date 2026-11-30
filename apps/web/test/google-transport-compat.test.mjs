import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { Readable } from "node:stream";

const require = createRequire(import.meta.url);

test("Google auth and Storage SDKs still send multipart uploads", { timeout: 10_000 }, async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, type: req.headers["content-type"], body: Buffer.concat(chunks).toString() });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"name":"logbook"}');
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const { OAuth2Client } = require("google-auth-library");
  const response = await new OAuth2Client().transporter.request({ url: `${endpoint}/upload`, method: "POST", timeout: 5000,
    multipart: [
      { headers: new Headers({ "Content-Type": "application/json" }), content: '{"name":"logbook"}' },
      { headers: new Headers({ "Content-Type": "text/plain" }), content: Readable.from(["page contents"]) },
    ],
  });
  assert.equal(response.status, 200);
  const { Storage } = require("@google-cloud/storage");
  const storageRequire = createRequire(require.resolve("@google-cloud/storage"));
  const { PassThroughClient } = storageRequire("google-auth-library");
  const storage = new Storage({ projectId: "local-test", apiEndpoint: endpoint, authClient: new PassThroughClient() });
  await storage.bucket("logbooks").file("logbook").save(Buffer.from("page contents"), {
    resumable: false, validation: false, contentType: "text/plain", timeout: 5000,
  });
  assert.equal(requests.length, 2);
  assert.match(requests[1].url, /^\/upload\/storage\/v1\/b\/logbooks\/o\?/);
  assert.equal(new URL(requests[1].url, endpoint).searchParams.get("uploadType"), "multipart");
  assert.equal(new URL(requests[1].url, endpoint).searchParams.get("name"), "logbook");
  assert.ok(requests[0].body.includes('"name":"logbook"'));
  assert.match(requests[1].body, /"contentType"\s*:\s*"text\/plain"/);
  for (const request of requests) {
    assert.match(request.type, /^multipart\/related; boundary=/);
    const boundary = request.type.match(/boundary="?([^";]+)/)[1];
    assert.ok(request.body.includes(`--${boundary}`));
    assert.ok(request.body.includes("page contents"));
  }
});
