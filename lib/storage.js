export const DEFAULT_SETTINGS = {
  updateOnStartup: true,
  globalIntervalMinutes: 0,
  rootFolderName: "RSS",
  rootFolderId: "",
  deleteBookmarksOnUnsubscribe: false
};

const DEFAULT_LIFECYCLE = {
  workerBootedAt: 0,
  lastAlarmCheckAt: 0,
  alarmIntervalMinutes: 0,
  alarmSource: "disabled",
  enabledFeedCount: 0,
  lastCycleAt: 0,
  lastCycleReason: "",
  lastCycleFeedCount: 0,
  lastPruneFeedCount: 0
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeFeedsMap(rawFeeds) {
  if (!isPlainObject(rawFeeds)) return {};
  const clean = {};
  for (const [id, entry] of Object.entries(rawFeeds)) {
    if (isPlainObject(entry)) {
      clean[id] = entry;
    }
  }
  return clean;
}

export async function getState() {
  const data = (await chrome.storage.local.get(["settings", "feeds"])) || {};
  const rawSettings = isPlainObject(data.settings) ? data.settings : {};
  return {
    settings: { ...DEFAULT_SETTINGS, ...rawSettings },
    feeds: sanitizeFeedsMap(data.feeds)
  };
}

export async function setState(state) {
  await chrome.storage.local.set(state);
}

export async function getSettings() {
  const { settings } = await getState();
  return settings;
}

export async function getLifecycle() {
  const data = (await chrome.storage.local.get(["lifecycle"])) || {};
  const rawLifecycle = isPlainObject(data.lifecycle) ? data.lifecycle : {};
  return { ...DEFAULT_LIFECYCLE, ...rawLifecycle };
}

const _queues = {};

/**
 * One writer at a time per storage key. The browser's lock covers all extension pages and the service worker;
 * the queue is only for runtimes without it (tests).
 */
function withLock(name, fn) {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request(`rss-book-${name}`, () => fn());
  const run = (_queues[name] ?? Promise.resolve()).then(() => fn());
  _queues[name] = run.catch(() => {});
  return run;
}

const withSettingsLock = (fn) => withLock("settings", fn);
const withLifecycleLock = (fn) => withLock("lifecycle", fn);
const withFeedLock = (fn) => withLock("feeds", fn);

export async function updateSettings(patch) {
  if (!isPlainObject(patch)) return;
  return withSettingsLock(async () => {
    const { settings } = await getState();
    await chrome.storage.local.set({ settings: { ...settings, ...patch } });
  });
}

export async function updateLifecycle(patch) {
  if (!isPlainObject(patch)) return;
  return withLifecycleLock(async () => {
    const lifecycle = await getLifecycle();
    await chrome.storage.local.set({ lifecycle: { ...lifecycle, ...patch } });
  });
}

export async function upsertFeed(feedId, patch) {
  return withFeedLock(async () => {
    const { feeds } = await getState();
    const safePatch = isPlainObject(patch) ? patch : {};
    feeds[feedId] = { ...(feeds[feedId] || {}), ...safePatch, id: feedId };
    await chrome.storage.local.set({ feeds });
  });
}

export async function patchExistingFeed(feedId, patch) {
  return withFeedLock(async () => {
    if (typeof feedId !== "string" || !feedId || !isPlainObject(patch)) return false;
    const { feeds } = await getState();
    if (!Object.hasOwn(feeds, feedId) || !isPlainObject(feeds[feedId])) return false;
    feeds[feedId] = { ...feeds[feedId], ...patch, id: feedId };
    await chrome.storage.local.set({ feeds });
    return true;
  });
}

/** Returns the feed as it was last stored, so the caller can clean up its folder. */
export async function removeFeed(feedId) {
  return withFeedLock(async () => {
    const { feeds } = await getState();
    const removed = Object.hasOwn(feeds, feedId) ? feeds[feedId] : null;
    delete feeds[feedId];
    await chrome.storage.local.set({ feeds });
    return removed;
  });
}

/** `current`: keys of the entries the feed holds right now. They are never dropped, or they would be delivered again. */
export async function mergeFeedSeen(feedId, seenDelta, current = new Set()) {
  return withFeedLock(async () => {
    if (typeof feedId !== "string" || !feedId || !isPlainObject(seenDelta)) return false;
    const { feeds } = await getState();
    const existing = Object.hasOwn(feeds, feedId) ? feeds[feedId] : undefined;
    if (!isPlainObject(existing)) return false;

    const existingSeen = isPlainObject(existing.seen) ? existing.seen : {};
    const merged = { ...existingSeen, ...seenDelta };
    const surplus = Object.keys(merged).length - 800;
    if (surplus > 0) {
      const old = Object.keys(merged).filter((key) => !current.has(key));
      old.sort((a, b) => (Number(merged[a]) || 0) - (Number(merged[b]) || 0));
      for (const key of old.slice(0, surplus)) delete merged[key];
    }
    feeds[feedId] = { ...existing, seen: merged, id: feedId };
    await chrome.storage.local.set({ feeds });
    return true;
  });
}

export async function getAllFeeds() {
  const { feeds } = await getState();
  return Object.values(feeds);
}

export async function getEnabledFeeds() {
  const feeds = await getAllFeeds();
  return feeds.filter((f) => Boolean(f?.enabled));
}
