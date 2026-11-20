const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = name => fs.readFileSync(path.join(__dirname, '../vendor/upstream/packages/canvas/src/public/js', name + '.js'), 'utf8');
const noop = () => {};
const hostile = '1" data-injected="yes"><i data-injected>payload</i>';

function canvas(t) {
  const dom = new JSDOM('<body></body>', { runScripts: 'outside-only', url: 'https://canvas.example' });
  t.after(() => dom.window.close());
  return dom.window;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

test('duplicate result controls preserve record IDs as a single attribute', t => {
  const w = canvas(t);
  w.eval(source('find-duplicates-modal'));
  const api = w.OrgLoom.findDuplicatesModal.mount({
    canvasState: {}, escapeHtml, recordOrdinal: r => r.id, renderBulkView: noop,
    deleteRecord: noop, markPendingDelete: noop, isRecordPendingDelete: () => false,
    showBulkToast: noop, getCyInstance: noop,
  });
  const overlay = w.document.createElement('div');
  overlay.innerHTML = '<div class="fdm-body"></div>';
  const records = [17, hostile].map(id => ({ id, objectName: 'Account', values: {Name: hostile} }));
  api._test.renderBody(overlay, [{objectName: 'Account', groups: [{records, fields: ['Name']}]}]);
  for (const attr of ['data-fdm-action', 'data-fdm-goto']) {
    assert.deepEqual(Array.from(overlay.querySelectorAll('[' + attr + ']'), el => el.getAttribute(attr)), ['17', hostile]);
  }
  assert.equal(overlay.querySelector('[data-injected]'), null);
});

test('migration banner falls back to the actual record count for malformed summaries', t => {
  const w = canvas(t);
  const app = source('app');
  const start = app.indexOf('function _renderMigrateBar()');
  const end = app.indexOf('function recomputeMigrationAnnotationsSync()', start);
  assert.ok(start >= 0 && end > start);
  w.document.body.innerHTML = '<div id="migrate-mode-bar"></div>';
  const render = w.Function('graph', 'canvasState', app.slice(start, end) + '\n_renderMigrateBar();');
  const mm = { active: true, summary: {total: hostile}, preparation: {excludedArtifactCount: [hostile]} };
  render(w.document, {migrateMode: mm, bulkRecords: [{}, {isTypeNode: true}]});
  const bar = w.document.querySelector('#migrate-mode-bar');
  assert.match(bar.textContent, /1 record prepared/);
  assert.equal(bar.querySelector('[data-injected]'), null);
  mm.summary.total = 5;
  mm.preparation.excludedArtifactCount = 2;
  render(w.document, {migrateMode: mm});
  assert.match(bar.textContent, /5 records prepared.*2 canvas-only items excluded/);
});

test('generation preview counts only arrays and keeps generated values literal', async t => {
  const w = canvas(t);
  w.eval(source('ai-generate'));
  let plan;
  const account = {name: 'Account', label: 'Account'};
  const api = w.OrgLoom.aiGenerate.mount({
    csrfFetch: async url => Response.json(url.endsWith('/status') ? {enabled: true} : plan),
    escapeHtml, showBulkToast: noop, canvasState: {allObjects: [account], selectedObjects: [account]},
    addToSelection: noop, renderBulkView: noop, getGraph: noop, startElapsedTicker: noop,
  });
  async function preview(response) {
    plan = response;
    await api.openModal();
    w.document.querySelector('#ai-scope-objects input').click();
    w.document.querySelector('#ai-scope-next').click();
    w.document.querySelector('#ai-gen-prompt').value = 'Create an account';
    w.document.querySelector('#ai-gen-submit').click();
    await new Promise(resolve => setImmediate(resolve));
  }
  for (const [associations, expected] of [[{length: '2'}, null], [[{}], '· 1 link']]) {
    await preview({records: [{objectName: 'Account', tempId: 1, values: {Name: hostile}}], associations, warnings: []});
    assert.equal(w.document.querySelector('.ai-gen-rec-field dd').textContent, hostile);
    assert.equal(w.document.querySelector('.ai-gen-headline-sub')?.textContent ?? null, expected);
    assert.equal(w.document.querySelector('[data-injected]'), null);
  }
  await preview({records: {length: hostile}, warnings: {length: hostile}});
  assert.equal(w.document.querySelector('#ai-gen-apply').disabled, true);
  assert.match(w.document.querySelector('#ai-gen-content').textContent, /No records to add/);
  assert.equal(w.document.querySelector('[data-injected]'), null);
});

