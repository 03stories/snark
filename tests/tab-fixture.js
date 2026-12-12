// A fresh Chrome profile for each test. Storage and query results are snapshots,
// so mutating a returned value never changes the saved state by itself.
function storage(data) {
  return {
    async get(keys) {
      const selected = keys == null ? Object.keys(data) : [].concat(keys);
      return structuredClone(Object.fromEntries(selected.filter((k) => k in data).map((k) => [k, data[k]])));
    },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(keys) { for (const key of [].concat(keys)) delete data[key]; },
  };
}

function event() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    async emit(...args) { await Promise.all(listeners.map((fn) => fn(...args))); },
  };
}

function collection(items) {
  const find = (id) => {
    const item = items.find((item) => item.id === id);
    if (!item) throw new Error('No such ID: ' + id);
    return item;
  };
  return {
    async query(filter) {
      return structuredClone(items.filter((item) => Object.entries(filter).every(([k, v]) => item[k] === v)));
    },
    async get(id) { return structuredClone(find(id)); },
    async update(id, fields) { return structuredClone(Object.assign(find(id), fields)); },
    async create(fields) {
      const id = Math.max(0, ...items.map((item) => item.id)) + 1;
      items.push({ id, ...fields });
      return this.get(id);
    },
  };
}

export function tabFixture({ local = {}, session = {}, sync = {}, tabs = [], groups = [] } = {}) {
  const moves = [];
  const tabGroups = { ...collection(groups), onUpdated: event() };
  globalThis.chrome = {
    storage: { local: storage(local), session: storage(session), sync: storage(sync) },
    tabGroups,
    tabs: {
      ...collection(tabs),
      onActivated: event(), onUpdated: event(), onRemoved: event(), onCreated: event(),
      async group({ tabIds, groupId, createProperties }) {
        const id = groupId ?? (await tabGroups.create(createProperties)).id;
        const group = await tabGroups.get(id);
        for (const tabId of tabIds) {
          const tab = await this.get(tabId);
          if (tab.windowId !== group.windowId) throw new Error('Wrong window');
          await this.update(tabId, { groupId: id });
        }
        return id;
      },
      async ungroup(id) { await this.update(id, { groupId: -1 }); },
      async move(ids, { index }) { moves.push({ ids, index }); },
      async remove(ids) {
        for (const id of [].concat(ids)) {
          const i = tabs.findIndex((tab) => tab.id === id);
          if (i < 0) throw new Error('Tab closed');
          tabs.splice(i, 1);
        }
      },
    },
    windows: { get: async (id) => ({ id, type: 'normal' }) },
  };
  return { local, session, sync, tabs, groups, moves };
}
