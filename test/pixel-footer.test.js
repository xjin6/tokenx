const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../assets/ui.html'), 'utf8');

test('compact dashboard no longer schedules an ambient footer animation', () => {
  assert.doesNotMatch(source, /dx-canvas|id="dx"|tokenxAnimState|Dither Crossing/);
  assert.doesNotMatch(source, /id="launch-notice"|id="dashboard-description"/);
  assert.match(source, /max-height:550px/);
  assert.match(source, /padding:20px 32px 31px/);
  assert.equal((source.match(/class="bridge-logo /g) || []).length,5);
  assert.match(source, /class="today-card/);
  assert.match(source, /class="plan-expiry/);
});
