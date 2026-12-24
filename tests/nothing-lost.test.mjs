// A feed with more new entries than one update takes, and a server that answers "unchanged" (304).
import { test } from "node:test";
import assert from "node:assert/strict";

test("entries beyond the first 20 follow with the next update, nothing twice", async () => {
  const store = { settings: {}, feeds: { f: { id: "f", url: "https://e.test/feed", enabled: true, title: "Feed", seen: {} } } };
  const marks = [];
  const on = {};
  const event = (name) => ({ addListener: (f) => { on[name] = f; } });
  globalThis.chrome = {
    i18n: { getMessage: (key) => key },
    alarms: { onAlarm: event("alarm"), get: async () => null, clear: async () => {}, create: async () => {} },
    bookmarks: {
      get: async (id) => [{ id }],
      getTree: async () => [{ id: "0", children: [{ id: "2", title: "Other bookmarks" }] }],
      getChildren: async () => [],
      create: async (m) => { if (m.url) marks.push(m.title); return { id: `n${marks.length}`, ...m }; }
    },
    runtime: { onInstalled: event("installed"), onStartup: event("startup"), onMessage: event("message") },
    storage: {
      onChanged: event("changed"),
      local: {
        get: async (keys) => structuredClone(Object.fromEntries([].concat(keys).map((k) => [k, store[k]]))),
        set: async (patch) => { Object.assign(store, structuredClone(patch)); }
      }
    }
  };
  const items = Array.from({ length: 25 }, (_, i) => `<item><title>T${i}</title><link>https://e.test/${i}</link></item>`);
  globalThis.fetch = async (url, init) => init?.headers?.["If-None-Match"]
    ? { ok: false, status: 304, url, headers: new Headers() }
    : { ok: true, status: 200, url, headers: new Headers({ ETag: "v1" }), text: async () => `<rss><channel><title>F</title>${items.join("")}</channel></rss>` };

  await import(`../sw.js?nothing-lost=${Date.now()}`).then((sw) => sw.bootPromise);
  const update = () => new Promise((resolve) => on.message({ action: "updateFeed", feedId: "f" }, {}, resolve));

  assert.deepEqual(await update(), { ok: true });
  assert.equal(marks.length, 20);
  await update();
  assert.equal(new Set(marks).size, 25);
  await update();
  assert.equal(marks.length, 25);
  assert.equal(store.feeds.f.lastEtag, "v1", "now the server may answer 'unchanged'");
  assert.equal(store.feeds.f.lastError, "");
});
