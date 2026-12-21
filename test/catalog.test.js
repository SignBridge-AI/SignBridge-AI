import test from "node:test";
import assert from "node:assert/strict";
import { pager } from "../web/scripts/pagination.js";
import { fetchCloudGestures } from "../web/scripts/gestures-api.js";

test("30-item pages reach all 1,037 entries and clamp after filtering", t => {
  globalThis.document = { createElement: () => ({ setAttribute() {}, replaceChildren() {}, append() {} }) };
  t.after(() => delete globalThis.document);
  const pages = pager({ after() {} }, "test", () => {});
  const items = Array.from({ length: 1037 }, (_, n) => n);
  const seen = [];
  for (let n = 1; n <= 35; n++) {
    pages.page = n;
    const batch = pages.slice(items);
    assert.equal(batch.length, n === 35 ? 17 : 30);
    seen.push(...batch);
  }
  assert.deepEqual(seen, items);
  assert.deepEqual(pages.slice([1]), [1]);
  assert.equal(pages.page, 1);
});

test("detector walks all template batches", t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async url => {
    if (url.includes("/auth/")) return Response.json({ enabled: false });
    const qs = new URL(url, "https://example.test").searchParams;
    assert.equal(qs.get("mode"), "detect");
    const start = (Number(qs.get("page")) - 1) * 200;
    const gestures = Array.from({ length: Math.min(1037 - start, 200) }, (_, i) => start + i);
    return Response.json({ gestures, pageSize: 200, total: 1037 });
  };
  return fetchCloudGestures().then(({ gestures }) => {
    assert.equal(gestures.length, 1037);
    assert.equal(gestures[1036], 1036);
  });
});
