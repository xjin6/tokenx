const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../services/cloudflare/public/support.js'), 'utf8');
function harness() {
  const context = vm.createContext({ customer: { code: 'TX-DEMO' }, profiles: new Map(), view: 'customer',
    tr: (key, values = {}) => ({ noLimit: 'No daily limit', assignedCredits: 'Assigned credits', dailyLimit: 'Daily allowance', hoursValue: values.hours + ' hr', minutesValue: values.minutes + ' min' })[key] });
  vm.runInContext(source.slice(source.indexOf('function allowance('), source.indexOf('function notice(')) +
    source.slice(source.indexOf('function acceptProfile('), source.indexOf('function acceptTicket(')), context);
  return context;
}
test('Support displays the selected quota unit rather than describing credit-limited customers as unlimited', () => {
  const page = harness();
  assert.equal(page.allowance({ quotaMode: 'credits', creditLimit: 1234.5, limitHours: null }), '1,234.5 AI credits');
  assert.equal(page.allowance({ quotaMode: 'time', limitHours: 2 }), '2 hr');
  assert.equal(page.allowance({ quotaMode: 'none', limitHours: null }), 'No daily limit');
  assert.equal(page.allowance({ quotaMode: 'credits', creditLimit: null, limitHours: null }), '—');
  assert.equal(page.supportsReset({quotaMode:'credits'}),false);
  assert.equal(page.allowanceLabel({quotaMode:'credits'}),'Assigned credits');
  assert.equal(page.supportsReset({quotaMode:'time'}),true);
  assert.equal(page.supportsReset({quotaMode:'none'}),false);
  assert.equal(page.allowanceLabel({quotaMode:'time'}),'Daily allowance');
});
test('new public quota metadata does not expose the administrators customer remark or raw tokens', () => {
  const page = harness();
  page.acceptProfile({ id: 'fixture', code: 'TX-DEMO', quotaMode: 'credits', creditLimit: 300,
    note: 'administrator-only remark', githubToken: 'never-display-this', limitHours: null });
  assert.equal(page.customer.quotaMode, 'credits'); assert.equal(page.customer.creditLimit, 300);
  assert.equal(page.customer.note, undefined); assert.equal(page.customer.githubToken, undefined);
});
