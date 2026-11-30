import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { Readable } from "node:stream";

const require = createRequire(import.meta.url);

test("Google transports load the patched UUID through CommonJS", () => {
  for (const client of ["gaxios", "teeny-request"]) {
    const { v4, v5 } = createRequire(require.resolve(client))("uuid");
    assert.match(v4(), /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    assert.throws(() => v5("x", v5.DNS, new Uint8Array(8), 4), RangeError);
  }
});

test("Google auth/storage transports still send multipart uploads with the UUID override", { timeout: 10_000 }, async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ type: req.headers["content-type"], body: Buffer.concat(chunks).toString() });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/upload`;
  const multipart = () => [
    { "Content-Type": "application/json", body: '{"name":"logbook"}' },
    { "Content-Type": "text/plain", body: Readable.from(["page contents"]) },
  ];
  const { Gaxios } = require("gaxios");
  const response = await new Gaxios().request({ url, method: "POST", timeout: 5000,
    multipart: multipart().map((part) => ({ headers: { "Content-Type": part["Content-Type"] }, content: part.body })),
  });
  assert.equal(response.status, 200);
  const { teenyRequest } = require("teeny-request");
  await new Promise((resolve, reject) => {
    teenyRequest({ uri: url, method: "POST", headers: {}, timeout: 5000, multipart: multipart() }, (error, res) => {
      if (error) return reject(error);
      assert.equal(res.statusCode, 200);
      resolve();
    });
  });
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.match(request.type, /^multipart\/related; boundary=/);
    const boundary = request.type.split("boundary=")[1];
    assert.ok(request.body.includes(`--${boundary}`));
    assert.ok(request.body.includes('"name":"logbook"'));
    assert.ok(request.body.includes("page contents"));
  }
});
