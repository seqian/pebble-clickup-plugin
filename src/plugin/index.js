// Pebble native plugin. OAuth's client secret is held by Pebble's App Store broker.
var API = 'https://api.clickup.com/api/v2';
var KEY_TOKEN = 'clickup.access';
var KEY_AUTH_TYPE = 'clickup.auth_type';
var KEY_REFRESH = 'clickup.broker_refresh';
var KEY_EXPIRY = 'clickup.expires_at';
var KEY_WORKSPACE = 'clickup.workspace';
var KEY_LIST = 'clickup.list';
var KEY_USER = 'clickup.user';
var SOURCES = ['reminders/configured', 'reminders/list'];
// Bundles use a single entrypoint; this core is inlined by scripts/build-plugin.mjs.
// BEGIN CORE
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ClickUpCore = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function normalizedName(value) { return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase(); }
  function resolveList(lists, name) {
    var normalized = normalizedName(name);
    if (!normalized) return { error: 'List name must not be empty.' };
    var matches = lists.filter(function (list) {
      return list && normalizedName(list.name) === normalized;
    });
    if (matches.length === 0) return { error: 'No list named "' + name + '" is accessible in this workspace.' };
    if (matches.length > 1) return { error: 'More than one list is named "' + name + '". Choose a specific list destination.' };
    return { list: matches[0] };
  }
  function dueInstant(value) {
    if (typeof value !== 'string') return null;
    var match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/i.exec(value);
    if (!match) return null;
    var yr = Number(match[1]), mo = Number(match[2]), day = Number(match[3]);
    var hour = Number(match[4]), min = Number(match[5]), sec = Number(match[6]);
    var leap = yr % 4 === 0 && (yr % 100 !== 0 || yr % 400 === 0);
    var days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (mo < 1 || mo > 12 || day < 1 || day > days[mo - 1] || hour > 23 || min > 59 || sec > 59 ||
        (match[8] && (Number(match[8]) > 23 || Number(match[9]) > 59))) return null;
    var date = new Date(value);
    return isNaN(date.getTime()) ? null : date.toISOString();
  }
  function taskPayload(args, userId) {
    var title = typeof args.title === 'string' ? args.title.trim() : '';
    if (!title) throw new Error('Task title must not be empty.');
    var assignee = Number(userId);
    if (!Number.isSafeInteger(assignee) || assignee <= 0) throw new Error('Reconnect your ClickUp account.');
    var data = { name: title, assignees: [assignee] };
    if (Object.prototype.hasOwnProperty.call(args, 'due_iso')) {
      var instant = dueInstant(args.due_iso);
      if (!instant) throw new Error('due_iso must be a valid RFC3339 date-time with an offset.');
      if (typeof args.timezone !== 'string' || !args.timezone.trim()) throw new Error('timezone is required with due_iso.');
      data.due_date = Date.parse(instant);
      data.due_date_time = true;
    }
    return data;
  }
  return { resolveList: resolveList, dueInstant: dueInstant, taskPayload: taskPayload };
}));

// END CORE

async function item(key) { return String(await Pebble.secureStorage.getItem(key) || '').trim(); }
async function saveAuth(bundle, authType) {
  if (!bundle || !bundle.access_token) throw new Error('ClickUp provided no access token.');
  await Pebble.secureStorage.setItem(KEY_TOKEN, String(bundle.access_token));
  localStorage.setItem(KEY_AUTH_TYPE, authType);
  if (bundle.broker_refresh) await Pebble.secureStorage.setItem(KEY_REFRESH, String(bundle.broker_refresh));
  else await Pebble.secureStorage.removeItem(KEY_REFRESH);
  var expires = Number(bundle.expires_in || 0);
  if (expires > 0) localStorage.setItem(KEY_EXPIRY, String(Date.now() + expires * 1000));
  else localStorage.removeItem(KEY_EXPIRY);
}
async function clearAuth() {
  await Pebble.secureStorage.removeItem(KEY_TOKEN);
  await Pebble.secureStorage.removeItem(KEY_REFRESH);
  localStorage.removeItem(KEY_EXPIRY);
  localStorage.removeItem(KEY_AUTH_TYPE);
  localStorage.removeItem(KEY_WORKSPACE);
  localStorage.removeItem(KEY_LIST);
  localStorage.removeItem(KEY_USER);
}
async function token() {
  var existing = await item(KEY_TOKEN);
  var expires = Number(localStorage.getItem(KEY_EXPIRY) || 0);
  if (existing && (!expires || Date.now() < expires - 60000)) return existing;
  var refresh = await item(KEY_REFRESH);
  if (!refresh) return expires ? '' : existing;
  var next;
  try { next = await Pebble.oauth.refresh('clickup', refresh); }
  catch (error) {
    if (error && error.code === 'REFRESH_REVOKED') {
      if (await item(KEY_REFRESH) === refresh) await clearAuth();
      return '';
    }
    throw error;
  }
  // Do not overwrite tokens produced by a concurrent login/refresh.
  if (await item(KEY_REFRESH) !== refresh) return item(KEY_TOKEN);
  await saveAuth(next, 'oauth');
  return item(KEY_TOKEN);
}
async function api(method, path, body, override) {
  var access = override || await authorization();
  if (!access) return { ok: false, status: 401 };
  var headers = { Authorization: access, Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  try {
    var response = await fetch(API + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined });
    var json = null;
    try { json = await response.json(); } catch (ignored) {}
    return { ok: response.ok, status: response.status, json: json };
  } catch (error) { return { ok: false, status: 0, error: error }; }
}
function fail(result, respond, fallback) {
  if (result.status === 401 || result.status === 403) return respond.error('AUTH_REQUIRED', 'Reconnect ClickUp or check account permissions.');
  if (result.status === 429) return respond.error('RATE_LIMITED', 'ClickUp rate limit reached. Please try later.');
  if (result.status === 0) return respond.error('PLUGIN_UNAVAILABLE', result.error && result.error.name === 'NotAllowedError' ?
    'Allow access to api.clickup.com in the plugin permissions.' : 'Unable to reach ClickUp; creation outcome may be unknown. Do not retry blindly.');
  var detail = result.json && typeof result.json.err === 'string' && result.json.err;
  respond.error('PLUGIN_UNAVAILABLE', detail || fallback || ('ClickUp request failed (HTTP ' + result.status + ').'));
}
async function authorization() {
  var access = await token();
  if (!access) return '';
  return localStorage.getItem(KEY_AUTH_TYPE) === 'personal' ? access : 'Bearer ' + access;
}
async function collection(path, key, access) {
  var result = await api('GET', path, null, access);
  if (!result.ok) return result;
  if (!result.json || !Array.isArray(result.json[key])) return { ok: false, status: 502 };
  return { ok: true, data: result.json[key] };
}
async function workspaces(access) { return collection('/team', 'teams', access); }
async function lists(workspace) {
  var access = await authorization();
  if (!access) return { ok: false, status: 401 };
  var spaces = await collection('/team/' + encodeURIComponent(workspace) + '/space?archived=false', 'spaces', access);
  if (!spaces.ok) return spaces;
  var destinations = new Map();
  function addLists(entries, parent) {
    entries.forEach(function (list) {
      if (!list || !list.id || !list.name || list.archived) return;
      var id = String(list.id);
      destinations.set(id, { id: id, name: list.name, label: parent + ' / ' + list.name });
    });
  }
  for (var space of spaces.data) {
    if (!space || !space.id || space.archived) continue;
    var path = '/space/' + encodeURIComponent(space.id);
    var direct = await collection(path + '/list?archived=false', 'lists', access);
    if (!direct.ok) return direct;
    addLists(direct.data, space.name);
    var folders = await collection(path + '/folder?archived=false', 'folders', access);
    if (!folders.ok) return folders;
    for (var folder of folders.data) {
      if (!folder || !folder.id || folder.archived) continue;
      var nested = await collection('/folder/' + encodeURIComponent(folder.id) + '/list?archived=false', 'lists', access);
      if (!nested.ok) return nested;
      addLists(nested.data, space.name + ' / ' + folder.name);
    }
  }
  return { ok: true, data: Array.from(destinations.values()) };
}
async function me(access) { return api('GET', '/user', null, access); }
function hasWorkspace() { return !!(localStorage.getItem(KEY_WORKSPACE) && localStorage.getItem(KEY_USER)); }
function configured() { return hasWorkspace() && !!localStorage.getItem(KEY_LIST); }
function reading(text) { return { shortText: { text: String(text) } }; }
Pebble.registerSourceHandler(async function (request, respond) {
  if (request.category !== 'reminders') return respond.error('INVALID_REQUEST');
  try {
    var signed = !!(await item(KEY_TOKEN));
    if (request.item === 'configured') {
      var ready = signed && configured();
      return respond.data({ validUntilMs: Date.now() + 60000, instances: [{
        instanceId: 'clickup', properties: { name: reading('ClickUp'),
          configured: { boolean: { value: ready }, shortText: { text: ready ? 'Ready' : 'Setup required' } } }
      }] });
    }
    if (request.item !== 'list') return respond.error('INVALID_REQUEST');
    if (!signed || !hasWorkspace()) return respond.error('AUTH_REQUIRED', 'Connect ClickUp and choose a workspace in Settings.');
    var workspace = localStorage.getItem(KEY_WORKSPACE);
    var result = await lists(workspace);
    if (!result.ok) return fail(result, respond, 'Unable to load ClickUp Lists.');
    var instances = result.data.map(function (list) {
      return { instanceId: list.id, properties: {
        name: reading(list.name), destination: reading(list.label),
        url: { longText: { text: 'https://app.clickup.com/' + encodeURIComponent(workspace) + '/v/li/' + encodeURIComponent(list.id) } }
      } };
    });
    respond.data({ validUntilMs: Date.now() + 900000, instances: instances });
  } catch (error) { respond.error('PLUGIN_UNAVAILABLE', 'Unable to load ClickUp destinations.'); }
});
Pebble.registerActionHandler(async function (request, respond) {
  if (request.action !== 'create_reminder') return respond.error('INVALID_REQUEST');
  var args = request.args || {};
  try {
    var workspace = localStorage.getItem(KEY_WORKSPACE), user = localStorage.getItem(KEY_USER);
    if (!workspace || !user || !(await item(KEY_TOKEN))) {
      return respond.error('AUTH_REQUIRED', 'Connect ClickUp and choose a workspace in Settings.');
    }
    var hasId = Object.prototype.hasOwnProperty.call(args, 'instanceId');
    var hasName = Object.prototype.hasOwnProperty.call(args, 'list_name');
    if (hasId && hasName) return respond.error('INVALID_ARGS', 'Specify a List ID or List name, not both.');
    if (hasId && (typeof args.instanceId !== 'string' || !args.instanceId.trim())) {
      return respond.error('INVALID_ARGS', 'Invalid List ID.');
    }
    if (hasName && (typeof args.list_name !== 'string' || !args.list_name.trim())) {
      return respond.error('INVALID_ARGS', 'Invalid List name.');
    }
    var useDefault = !hasId && !hasName;
    var id = useDefault ? localStorage.getItem(KEY_LIST) : args.instanceId;
    if (useDefault && !id) return respond.error('INVALID_ARGS', 'Choose a default ClickUp List in Settings or specify a destination.');
    var payload;
    try { payload = ClickUpCore.taskPayload(args, user); }
    catch (error) { return respond.error('INVALID_ARGS', error.message); }

    var loaded = await lists(workspace);
    if (!loaded.ok) return fail(loaded, respond, 'Unable to validate the ClickUp List.');
    if (hasName) {
      var found = ClickUpCore.resolveList(loaded.data, args.list_name);
      if (found.error) return respond.error('INVALID_ARGS', found.error);
      id = found.list.id;
    } else if (!loaded.data.some(function (list) { return list.id === id; })) {
      return respond.error('INVALID_ARGS', useDefault ?
        'The default List is no longer available. Choose another List in Settings.' :
        'That List is not accessible in the selected workspace.');
    }

    var access = await authorization();
    if (localStorage.getItem(KEY_WORKSPACE) !== workspace || localStorage.getItem(KEY_USER) !== user ||
        (useDefault && localStorage.getItem(KEY_LIST) !== id)) {
      return respond.error('INVALID_ARGS', 'ClickUp settings changed. Please try again.');
    }
    if (!access) return respond.error('AUTH_REQUIRED', 'Reconnect ClickUp in Settings.');
    var created = await api('POST', '/list/' + encodeURIComponent(id) + '/task', payload, access);
    if (!created.ok) return fail(created, respond, 'ClickUp could not create the task.');
    var task = created.json;
    if (!task || !task.id) return respond.error('PLUGIN_UNAVAILABLE', 'ClickUp did not return a task ID. Check ClickUp before attempting again.');
    respond.ok({ text: 'Created “' + payload.name + '” in ClickUp.',
      url: task.url || 'https://app.clickup.com/t/' + encodeURIComponent(task.id) });
  } catch (error) { respond.error('PLUGIN_UNAVAILABLE', 'Unable to complete the ClickUp request. Check ClickUp before attempting again.'); }
});
Pebble.registerConfigHandler(async function (message, respond) {
  try {
    switch (message && message.type) {
      case 'status': {
        var signed = !!(await item(KEY_TOKEN));
        return respond({ connected: signed, ready: signed && configured() });
      }
      case 'connect':
      case 'connect_personal': {
        var personal = message.type === 'connect_personal';
        var bundle = personal ? { access_token: String(message.token || '').trim() } : await Pebble.oauth.authorize('clickup');
        if (!bundle || !bundle.access_token) return respond({ error: 'Enter a ClickUp API token or sign in again.' });
        var access = personal ? bundle.access_token : 'Bearer ' + bundle.access_token;
        var profile = await me(access);
        var userId = profile.json && profile.json.user && Number(profile.json.user.id);
        if (!profile.ok || !Number.isSafeInteger(userId) || userId <= 0) {
          return respond({ error: 'Could not validate your ClickUp account. Check the credentials and try again.' });
        }
        var all = await workspaces(access);
        if (!all.ok) return respond({ error: 'Could not load authorized ClickUp workspaces.' });
        await saveAuth(bundle, personal ? 'personal' : 'oauth');
        localStorage.setItem(KEY_USER, String(userId));
        localStorage.removeItem(KEY_WORKSPACE);
        localStorage.removeItem(KEY_LIST);
        Pebble.refreshSources(SOURCES);
        return respond({ connected: true, ready: false });
      }
      case 'workspaces': {
        var ws = await workspaces();
        if (!ws.ok) return fail(ws, { error: function (code, message) { respond({ error: message }); } }, 'Unable to load workspaces.');
        return respond({ workspaces: ws.data, selected: localStorage.getItem(KEY_WORKSPACE) || '' });
      }
      case 'select_workspace': {
        var requested = String(message.id || '');
        var currentUser = localStorage.getItem(KEY_USER);
        var availableWorkspaces = await workspaces();
        if (!availableWorkspaces.ok || !currentUser || currentUser !== localStorage.getItem(KEY_USER)) {
          return respond({ error: 'Cannot validate workspace.' });
        }
        if (!requested || !availableWorkspaces.data.some(function (w) { return String(w.id) === requested; })) {
          return respond({ error: 'Workspace not accessible.' });
        }
        if (localStorage.getItem(KEY_WORKSPACE) !== requested) localStorage.removeItem(KEY_LIST);
        localStorage.setItem(KEY_WORKSPACE, requested);
        Pebble.refreshSources(SOURCES);
        return respond({ workspace: requested });
      }
      case 'lists':
      case 'select_list': {
        var workspace = localStorage.getItem(KEY_WORKSPACE), user = localStorage.getItem(KEY_USER);
        if (!workspace || !user || workspace !== message.workspace) return respond({ error: 'Select a workspace first.' });
        var available = await lists(workspace);
        if (workspace !== localStorage.getItem(KEY_WORKSPACE) || user !== localStorage.getItem(KEY_USER)) {
          return respond({ error: 'ClickUp settings changed. Reopen settings to continue.' });
        }
        var selected = localStorage.getItem(KEY_LIST) || '';
        if (!available.ok) return respond({ selected: selected, error: 'Unable to load ClickUp Lists.' });
        if (message.type === 'lists') return respond({ lists: available.data, selected: selected });
        if (!available.data.some(function (list) { return list.id === message.id; })) {
          return respond({ error: 'That List is not accessible in the selected workspace.' });
        }
        localStorage.setItem(KEY_LIST, message.id);
        Pebble.refreshSources(SOURCES);
        return respond({ selected: message.id });
      }
      case 'disconnect':
        await clearAuth();
        Pebble.refreshSources(SOURCES);
        return respond({ connected: false, ready: false });
      default: return respond({ error: 'Unsupported settings request.' });
    }
  } catch (error) { respond({ error: 'The ClickUp settings request failed. Please try again.' }); }
});
