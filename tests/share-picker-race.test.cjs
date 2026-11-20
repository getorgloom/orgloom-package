'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../vendor/upstream/packages/canvas/src/public/js/canvas-share.js'), 'utf8');
const teammate = { id: '005000000000002AAA', name: 'Chosen teammate', email: 'qa@example.test' };
const other = { id: '005000000000003AAA', name: 'Other teammate', email: 'other@example.test' };
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, fetch) {
  const dom = new JSDOM('<div id="picker"></div>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, timers = new Map(), calls = [];
  let timerId = 0;
  w.setTimeout = callback => { timers.set(++timerId, callback); return timerId; };
  w.clearTimeout = id => timers.delete(id);
  w.eval(source);
  const noop = () => {};
  const share = w.OrgLoom.canvasShare.mount({
    canvasState: {}, csrfFetch: async url => {
      calls.push(url);
      return fetch ? fetch(url) : { ok: true, json: async () => ({ users: [other, teammate] }) };
    },
    escapeHtml: value => String(value), showBulkToast: noop, showConfirmDialog: noop,
    _hasCap: () => true, getWorkspacePlan: () => 'team', refreshCapabilities: noop,
    _invalidateShareCountForCanvas: noop,
  });
  const host = w.document.querySelector('#picker');
  const picker = share.attachSfUserPicker(host);
  const input = host.querySelector('input');
  return {
    host, picker, calls,
    type(value) { input.value = value; input.dispatchEvent(new w.Event('input')); },
    async runDebounce() {
      for (const [id, callback] of [...timers]) { timers.delete(id); callback(); }
      await flush();
    },
  };
}

test('choosing a cached teammate cancels the pending search so results cannot cover Share', async t => {
  const h = fixture(t);
  h.type('');
  await h.runDebounce();
  h.type('qa');
  // Results from the focus search can still be clicked before the 220ms debounce.
  h.host.querySelector(`[data-user-id="${teammate.id}"]`).click();
  await h.runDebounce();
  assert.equal(h.picker.getPicked().id, teammate.id);
  assert.equal(h.host.querySelector('.sf-user-picker-results').hidden, true);
  assert.equal(h.calls.length, 1, 'the queued query must not run after selection');
});

test('selecting a teammate invalidates a search response whose JSON is still pending', async t => {
  let complete;
  const h = fixture(t, () => ({ ok: true, json: () => new Promise(resolve => { complete = resolve; }) }));
  h.type('other');
  await h.runDebounce();
  h.picker.setPicked(teammate);
  complete({ users: [other] });
  await flush();
  assert.equal(h.host.querySelector('.sf-user-picker-results').hidden, true);
  assert.equal(h.host.querySelectorAll('.sf-user-picker-row').length, 0, 'stale responses must not repopulate the picker');
  assert.equal(h.picker.getPicked().id, teammate.id);
});

test('changing the teammate still opens suggestions and permits a fresh search', async t => {
  const h = fixture(t);
  h.type('stale');
  h.picker.setPicked(teammate);
  h.picker.clear();
  await h.runDebounce();
  assert.equal(h.picker.getPicked(), null);
  assert.equal(h.host.querySelector('.sf-user-picker-results').hidden, false);
  assert.ok(h.calls.length > 0);
  assert.ok(h.calls.every(url => !url.includes('q=stale')));
  h.type('other');
  await h.runDebounce();
  assert.ok(h.calls.at(-1).endsWith('&q=other'));
  h.host.querySelector(`[data-user-id="${other.id}"]`).click();
  assert.equal(h.picker.getPicked().id, other.id);
  assert.equal(h.host.querySelector('.sf-user-picker-results').hidden, true);
});
