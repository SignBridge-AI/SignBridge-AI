import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { resolveGestureImageUrl } from "../lib/storage.js";

const origin = "https://example.test";
const id = "11111111-1111-4111-8111-111111111111";
const urlFor = key => resolveGestureImageUrl({
  id, image_key: key, visibility: "public", status: "approved",
});

function worker(fetch) {
  const handlers = {};
  const store = new Map();
  const cache = {
    match: async request => store.get(request.url)?.clone(),
    put: async (request, response) => store.set(request.url, response),
    keys: async () => [...store.keys()].map(url => new Request(url)),
    delete: async request => store.delete(request.url),
  };
  runInNewContext(readFileSync(new URL("../web/sw.js", import.meta.url), "utf8"), {
    URL, Response, fetch, caches: { open: async () => cache },
    self: { location: { origin }, addEventListener: (type, fn) => { handlers[type] = fn; } },
  });
  return path => {
    let result;
    handlers.fetch({
      request: new Request(new URL(path, origin)),
      respondWith: promise => { result = promise; },
    });
    return result;
  };
}

test("concurrent and offline reads reuse one download until the object key changes", async () => {
  let requests = 0;
  let offline = false;
  const load = worker(async () => {
    requests++;
    if (offline) throw new Error("offline");
    return new Response(String(requests), { headers: { "content-type": "image/webp" } });
  });
  const first = await urlFor("public/first.webp");
  const [a, b] = await Promise.all([load(first), load(first)]);
  assert.equal(await a.text(), "1");
  assert.equal(await b.text(), "1");
  offline = true;
  assert.equal(await (await load(first)).text(), "1");
  offline = false;
  assert.equal(await (await load(await urlFor("public/second.webp"))).text(), "2");
  assert.equal(requests, 2);
  assert.equal(load("https://storage.example.test/private.webp?X-Amz-Signature=test"), undefined);
  assert.equal(load("/api/gestures?admin=1"), undefined);
});

test("failed responses are not cached and a storage outage pauses new downloads", async () => {
  let calls = 0;
  const load = worker(async () => new Response(null, { status: ++calls === 1 ? 404 : 503 }));
  const url = await urlFor("public/image.webp");
  assert.equal((await load(url)).status, 404);
  assert.equal((await load(url)).status, 503);
  assert.equal((await load(url)).status, 503);
  assert.equal(calls, 2);
});
