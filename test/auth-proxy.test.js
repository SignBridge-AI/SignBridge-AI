import assert from "node:assert/strict";
import test from "node:test";
import proxy from "../lib/auth-proxy.js";

async function request(method, path, body) {
  const res = { setHeader() {}, end() {} };
  await proxy({ method, url: "/api/auth" + path, headers: { host: "localhost" }, body }, res);
  return res.statusCode;
}

test("only social sign-in and supporting auth routes reach Neon", async t => {
  const previous = process.env.NEON_AUTH_URL;
  process.env.NEON_AUTH_URL = "https://auth.invalid";
  t.after(() => {
    if (previous === undefined) delete process.env.NEON_AUTH_URL;
    else process.env.NEON_AUTH_URL = previous;
  });
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const path of ["/sign-in/email", "/sign-up/email", "/reset-password", "/sign-in/magic-link"]) {
    assert.equal(await request("POST", path, {}), 404);
  }
  assert.equal(await request("POST", "/sign-in/social", { provider: "credential" }), 400);
  assert.equal(upstream.mock.callCount(), 0);

  for (const provider of ["google", "microsoft", "github"]) {
    const payload = { provider, callbackURL: "http://localhost/" };
    assert.equal(await request("POST", "/sign-in/social", payload), 200);
    assert.deepEqual(JSON.parse(upstream.mock.calls.at(-1).arguments[1].body), payload);
    assert.equal(await request("GET", "/callback/" + provider), 200);
  }
  assert.equal(await request("GET", "/get-session?neon_auth_session_verifier=test"), 200);
  assert.equal(await request("GET", "/token"), 200);
  assert.equal(await request("POST", "/sign-out", {}), 200);
  assert.equal(upstream.mock.callCount(), 9);
});
