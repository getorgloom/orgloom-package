const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const origin = 'https://canvas.example';
const marker = '<i data-injected>untrusted</i>';
const shared = path.join(__dirname, '../vendor/upstream/packages/canvas/src/public/js');

async function renderUpload(t, endpoint, response) {
  const dom = new JSDOM('<body></body>', {url: origin, runScripts: 'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.TextDecoder = TextDecoder;
  for (const file of ['encrypted-fields', 'upload-fixes-sidebar', 'upload-modal']) {
    w.eval(fs.readFileSync(path.join(shared, file + '.js'), 'utf8'));
  }
  const record = {id: 1, objectName: 'Account', values: {Name: 'Fixture'}};
  if (endpoint === '/api/upload/bulk') record._csvOperation = 'upsert';
  if (endpoint === '/api/upload') Object.assign(record, {loadedFromId: '001000000000001', pendingDelete: true});
  const requests = [];
  const noop = () => {};
  const ui = w.OrgLoom.uploadModal.mount({
    canvasState: {bulkRecords: [record], bulkSelectedIds: new Set(), bulkAssociations: [], describeCache: {Account: {fields: []}}},
    csrfFetch: async (url) => {
      requests.push(url);
      if (url === '/api/records/access') return Response.json({results: [{tempId: 1, access: {checked: true, hasDeleteAccess: true}}]});
      if (url === '/api/upload/access-check') return Response.json({ok: true});
      assert.equal(url, endpoint);
      return typeof response === 'function' ? response(w.document) : response;
    },
    escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]),
    validateBulkRecords: () => ({issues: [], byRecordId: new Map(), missingDescribes: new Set()}),
    computeUploadOrder: () => ({cycleIds: new Set()}), isRecordModified: () => true,
    isRecordPendingDelete: r => !!r.pendingDelete, recordOrdinal: () => 1,
    showConfirmDialog: () => true, showBulkSwitchWarning: () => true, startElapsedTicker: () => noop,
    ensureDescribe: noop, renderBulkView: noop, showBulkToast: noop, getMeInfo: () => ({}), openRecordForCurrentUser: noop,
  });
  await ui.confirmUpload();
  assert.ok(requests.includes(endpoint), JSON.stringify(requests));
  return w.document.querySelector('#upload-modal-content');
}

for (const endpoint of ['/api/upload/graph', '/api/upload', '/api/upload/bulk']) {
  test(endpoint + ' keeps sign-in links on the canvas origin', async t => {
    for (const [loginUrl, expected] of [
      ['/\t/foreign.example/login', '/auth/login'],
      ['/auth/login?force=1&allowedOrg=abc', '/auth/login?force=1&allowedOrg=abc'],
    ]) {
      const content = await renderUpload(t, endpoint, Response.json({loginUrl}, {status: 401}));
      assert.equal(content.querySelector('[data-sf-oauth-popup]').href, origin + expected);
    }
  });
}

for (const endpoint of ['/api/upload/graph', '/api/upload/bulk']) {
  test(endpoint + ' renders only valid quota counters', async t => {
    for (const [uploadsUsed, uploadCap] of [[marker, 10], [1, marker], [0, 10]]) {
      const content = await renderUpload(t, endpoint, Response.json({code: 'upload_cap_reached', error: marker, uploadsUsed, uploadCap}, {status: 402}));
      assert.equal(content.querySelector('[data-injected]'), null);
      assert.equal(content.querySelector('.banner').textContent, marker);
      assert.equal(content.textContent.includes('Used 0 of 10 uploads'), uploadsUsed === 0);
    }
  });
}

test('Salesforce rejection details remain literal text and the fix targets the original field', async t => {
  const field = 'Name" data-injected="' + marker;
  const content = await renderUpload(t, '/api/upload/graph', Response.json({
    results: [{tempId: 1, objectName: 'Account', success: false, error: marker, errorCode: marker, fields: [field]}],
  }));
  assert.equal(content.querySelector('.upload-fix-message').textContent, marker);
  assert.equal(content.querySelector('.upload-error-details').textContent, marker);
  assert.equal(content.querySelector('[data-upload-focus-field]').dataset.uploadFocusField, field);
  assert.equal(content.querySelector('[data-injected]'), null);
});

test('bulk progress treats streamed counters as numbers', async t => {
  const snapshots = [];
  const event = (type, data) => new TextEncoder().encode('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');
  const key = {operation: 'upsert', objectName: 'Account'};
  const events = [
    event('start', {totalLevels: marker, levels: [{level: marker, groups: [{...key, count: marker}]}]}),
    event('job-event', {...key, processed: marker, failed: marker}),
    event('start', {totalLevels: 1, levels: [{level: 0, groups: [{...key, count: 5}]}]}),
    event('job-event', {...key, processed: 3, failed: 1}),
    event('complete', {results: []}),
  ];
  await renderUpload(t, '/api/upload/bulk', document => new Response(new ReadableStream({
    pull(controller) {
      const levels = document.querySelector('#bp-levels');
      if (levels) snapshots.push({injected: !!levels.querySelector('[data-injected]'), text: levels.textContent});
      if (events.length) controller.enqueue(events.shift());
      else controller.close();
    },
  }, {highWaterMark: 0})));
  assert.ok(snapshots.some(s => s.text.includes('Level — of —') && s.text.includes('0 / 0 processed')));
  assert.ok(snapshots.some(s => s.text.includes('3 / 5 processed') && s.text.includes('1 failed')));
  assert.ok(snapshots.every(s => !s.injected));
});
