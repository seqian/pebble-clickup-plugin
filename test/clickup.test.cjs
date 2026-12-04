const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const bundle = readFileSync(join(__dirname, '../src/plugin/index.js'), 'utf8');

function plugin() {
  const settings = new Map();
  const credentials = new Map();
  const direct = [{ id: '100', name: 'Planning' }, { id: '300', name: 'Archived', archived: true }];
  const nested = [{ id: '200', name: 'Operations' }];
  const tasks = [];
  const requests = [];
  const handlers = {};
  let failCreation = false;
  const storage = (items) => ({
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: (key) => items.delete(key),
  });

  runInNewContext(bundle, {
    localStorage: storage(settings),
    Pebble: {
      secureStorage: storage(credentials),
      oauth: { authorize: async (slug) => {
        assert.equal(slug, 'clickup');
        return { access_token: 'oauth-token' };
      } },
      registerActionHandler: (handler) => { handlers.action = handler; },
      registerConfigHandler: (handler) => { handlers.config = handler; },
      registerSourceHandler: (handler) => { handlers.source = handler; },
      refreshSources: () => {},
    },
    fetch: async (url, options) => {
      const { origin, pathname, search } = new URL(url);
      requests.push({ origin, pathname, search, auth: options.headers.Authorization, method: options.method });
      let data;
      switch (pathname) {
        case '/api/v2/user': data = { user: { id: 42 } }; break;
        case '/api/v2/team': data = { teams: [{ id: '1', name: 'Work' }, { id: '2', name: 'Other' }] }; break;
        case '/api/v2/team/1/space': data = { spaces: [{ id: '10', name: 'Product' }] }; break;
        case '/api/v2/team/2/space': data = { spaces: [] }; break;
        case '/api/v2/space/10/list': data = { lists: direct }; break;
        case '/api/v2/space/10/folder': data = { folders: [{ id: '20', name: 'Delivery' }] }; break;
        case '/api/v2/folder/20/list': data = { lists: nested }; break;
        case '/api/v2/list/100/task':
        case '/api/v2/list/200/task':
          tasks.push({ path: pathname, payload: JSON.parse(options.body) });
          if (failCreation) throw new Error('Connection lost');
          data = { id: 'task-id', url: 'https://app.clickup.com/t/task-id' };
          break;
        default: throw new Error('Unexpected request: ' + pathname);
      }
      return { ok: true, status: 200, json: async () => data };
    },
  });

  return {
    config: (message) => new Promise((resolve) => handlers.config(message, resolve)),
    source: (item) => new Promise((resolve) => handlers.source(
      { category: 'reminders', item },
      { data: resolve, error: (code, error) => resolve({ code, error }) },
    )),
    create: (args) => new Promise((resolve) => handlers.action(
      { action: 'create_reminder', args: { title: 'Review', ...args } },
      { ok: resolve, error: (code, error) => resolve({ code, error }) },
    )),
    direct, nested, tasks, requests, credentials,
    failCreation: () => { failCreation = true; },
  };
}

async function connect(app, message = { type: 'connect' }) {
  assert.equal((await app.config(message)).connected, true);
  assert.equal((await app.config({ type: 'select_workspace', id: '1' })).workspace, '1');
}

test('configure OAuth, discover folderless and nested Lists, and create tasks by default, name and ID', async () => {
  const app = plugin();
  await connect(app);
  assert.equal((await app.source('configured')).instances[0].properties.configured.boolean.value, false);
  assert.match((await app.create()).error, /Choose a default ClickUp List/);
  const destinations = await app.source('list');
  assert.deepEqual(Array.from(destinations.instances, ({ instanceId }) => instanceId), ['100', '200']);
  assert.equal(destinations.instances[1].properties.destination.shortText.text, 'Product / Delivery / Operations');
  assert.equal((await app.config({ type: 'select_list', workspace: '1', id: '100' })).selected, '100');
  assert.equal((await app.source('configured')).instances[0].properties.configured.boolean.value, true);
  assert.equal((await app.create()).url, 'https://app.clickup.com/t/task-id');
  await app.create({ list_name: ' operations ' });
  await app.create({ instanceId: '200' });
  assert.deepEqual(app.tasks.map(({ path }) => path), [
    '/api/v2/list/100/task', '/api/v2/list/200/task', '/api/v2/list/200/task',
  ]);
  assert.deepEqual(app.tasks[0].payload, { name: 'Review', assignees: [42] });
  assert.ok(app.requests.every(({ auth, origin }) => auth === 'Bearer oauth-token' && origin === 'https://api.clickup.com'));
  assert.ok(app.requests.filter(({ pathname }) => /\/(space|folder|list)$/.test(pathname)).every(({ search }) => search === '?archived=false'));
});

test('personal tokens use raw authorization and disconnect removes the token', async () => {
  const app = plugin();
  await connect(app, { type: 'connect_personal', token: ' pk_test ' });
  assert.ok(app.requests.every(({ auth }) => auth === 'pk_test'));
  await app.config({ type: 'disconnect' });
  assert.equal(app.credentials.size, 0);
  assert.equal((await app.create()).code, 'AUTH_REQUIRED');
});

test('unavailable, ambiguous and stale destinations cannot create tasks', async () => {
  const app = plugin();
  await connect(app);
  assert.match((await app.config({ type: 'select_list', workspace: '1', id: '300' })).error, /not accessible/);
  await app.config({ type: 'select_list', workspace: '1', id: '100' });
  app.direct[0].archived = true;
  assert.match((await app.create()).error, /no longer available/);
  app.nested.push({ id: '201', name: 'Operations' });
  assert.match((await app.create({ list_name: 'Operations' })).error, /More than one/);
  await app.config({ type: 'select_workspace', id: '2' });
  assert.match((await app.config({ type: 'select_list', workspace: '1', id: '200' })).error, /workspace/);
  assert.match((await app.create()).error, /Choose a default ClickUp List/);
  assert.equal(app.tasks.length, 0);
});

test('a task POST with an uncertain outcome is never retried automatically', async () => {
  const app = plugin();
  await connect(app);
  app.failCreation();
  assert.equal((await app.create({ instanceId: '100' })).code, 'PLUGIN_UNAVAILABLE');
  assert.equal(app.tasks.length, 1);
});
