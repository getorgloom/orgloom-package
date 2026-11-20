const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const marker = '<i data-injected>fixture</i>';
const noop = () => {};

function loadRenderer(t, file) {
  const dom = new JSDOM('<body></body>', { url: 'https://canvas.example', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const script = path.join(__dirname, '../vendor/upstream/packages/canvas/src/public/js', file + '.js');
  dom.window.eval(fs.readFileSync(script, 'utf8'));
  return dom.window;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

test('SOQL preview handles malformed limits and preserves valid counts and record names', async t => {
  const w = loadRenderer(t, 'soql-import');
  let response;
  const ui = w.OrgLoom.soqlImport.mount({
    canvasState: {}, showBulkToast: noop, escapeHtml, csrfFetch: async () => Response.json(response),
    addToSelection: noop, renderBulkView: noop, getGraph: noop, clearBulkUserDeleted: noop,
    relayoutNewRecords: noop, setSkipNextCyAutoPan: noop, clearEmptyStarterCard: noop,
  });
  ui.openModal();
  w.document.querySelector('#soql-query').value = 'SELECT Id, Name FROM Account';
  for (const [counts, expected] of [
    [{capped: true, cap: marker, returned: marker}, '500-record import cap; showing the first 1'],
    [{truncated: true, totalSize: marker, returned: marker}, 'results were truncated; showing the first 1'],
    [{capped: true, cap: 50, returned: 1}, '50-record import cap; showing the first 1'],
    [{truncated: true, totalSize: 6, returned: 1}, 'matches 6 records; showing the first 1'],
  ]) {
    response = {...counts, records: [{objectName: 'Account', values: {Name: marker}}]};
    w.document.querySelector('#soql-preview-btn').click();
    await new Promise(resolve => setImmediate(resolve));
    const preview = w.document.querySelector('#soql-preview');
    assert.ok(preview.querySelector('.banner').textContent.includes(expected));
    assert.equal(preview.querySelector('.soql-col-name').textContent, marker);
    assert.equal(preview.querySelector('[data-injected]'), null);
  }
});

test('recall renders inert names and only links records through a credential-free HTTPS origin', async t => {
  const w = loadRenderer(t, 'upload-history');
  let instanceUrl;
  const ui = w.OrgLoom.uploadHistory.mount({
    escapeHtml, showBulkToast: noop, hasCapability: () => true, isCapabilityReady: () => true,
    refreshCapabilities: noop, csrfFetch: async url => url.includes('recall-preflight')
      ? Response.json({batch: {instanceUrl}, clean: [{objectName: 'Account', sfId: 'a/b', recordName: marker}]})
      : Response.json({batches: [{id: 'batch', status: 'uploaded', createdAt: 1, recordCount: 1}]}),
  });
  for (const base of ['javascript:alert(1)//', 'http://example.com', 'https://login@evil.example', 'invalid', 'https://org.my.salesforce.com/a?x']) {
    instanceUrl = base;
    ui.openModal();
    await new Promise(resolve => setImmediate(resolve));
    w.document.querySelector('[data-uh-recall]').click();
    await new Promise(resolve => setImmediate(resolve));
    const row = w.document.querySelector('.uh-record-identity');
    assert.ok(row.textContent.includes(marker));
    assert.equal(row.querySelector('[data-injected]'), null);
    const expected = base.startsWith('https://org.') ? 'https://org.my.salesforce.com/lightning/r/Account/a%2Fb/view' : undefined;
    assert.equal(row.querySelector('a')?.href, expected);
    assert.equal(w.document.querySelector('[data-uh-delete-record]').checked, true);
  }
});
