import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {operations as sql} from '../../../scripts/historical-credit-adjustment.mjs';

const legacy = 'github-2026-10-21';
const migrations = new URL('../migrations/', import.meta.url);
const migrate = (db, name) => db.exec(readFileSync(new URL(name, migrations), 'utf8'));
const mig = '0022_historical_credit_adjustment.sql';
const fields = ['microcredits','priced_requests','unpriced_requests','incomplete_requests','input_tokens',
  'output_tokens','cached_input_tokens','cache_write_tokens'];

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  for (const file of readdirSync(migrations).filter(file => file.endsWith('.sql') && file < mig).sort()) migrate(db, file);
  function license(id) {
    db.prepare(`INSERT INTO licenses(id,code_digest,prefix,note,source_id,created_at,credit_limit_microcredits)
      VALUES(?,?,?,?,'default',1,15)`).run(id, id, id, id);
  }
  function add(id, day, {version = legacy, billed = 0, p = 0, u = 1, input = 1000, output = 100, read = 100, write = 50} = {}) {
    const amounts = [billed,p,u,0,input,output,read,write];
    for (const [table, keys, ids] of [
      ['license_credit_totals',['license_id'],[id]],
      ['license_credit_days',['license_id','usage_date'],[id,day]],
    ]) {
      const cols = [...keys,...fields,'first_reported_at','last_reported_at','pricing_version'];
      db.prepare(`INSERT INTO ${table} (${cols}) VALUES (${cols.map(() => '?')})
        ON CONFLICT(${keys}) DO UPDATE SET ${fields.map(k => `${k}=${k}+excluded.${k}`)},
        pricing_version=CASE WHEN ${table}.pricing_version=excluded.pricing_version THEN excluded.pricing_version ELSE 'mixed' END`)
        .run(...ids,...amounts,1,2,version);
    }
  }
  const record = (q) => ({...db.prepare(q).get()});
  const run = (q) => db.prepare(q).run().changes;
  const preserved = () => ['licenses','license_credit_totals','license_credit_days','license_usage','license_daily_state','license_daily_periods'].map(table => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name).filter(n => !n.startsWith('historical_'));
    return db.prepare(`SELECT ${columns} FROM ${table} ORDER BY rowid`).all();
  });
  return {db,license,add,record,run,preserved};
}

test('snapshot captures exclusively old-version deltas through a mixed-version cutover and stops at freeze', t => {
  const f = setup(t); f.license('A');
  f.add('A','2026-11-17'); f.add('A','2026-11-18',{p:1,u:2,billed:4000});
  migrate(f.db,mig);
  f.add('A','2026-11-18',{version:'new',p:20,u:0,billed:58000000});
  f.add('A','2026-11-18',{p:0,u:2,billed:0});
  f.add('A','2026-11-26'); f.add('A','2026-11-26',{version:'new',p:3,u:0,billed:150000});
  // An old-version delayed report may also arrive for an entirely new day.
  f.add('A','2026-11-19',{version:'new',p:2,u:0,billed:700}); f.add('A','2026-11-19');
  const basis = f.record("SELECT priced,unpriced,known_microcredits,input_tokens FROM historical_credit_inputs WHERE usage_date='2026-11-18'");
  assert.deepEqual(basis,{priced:1,unpriced:4,known_microcredits:4000,input_tokens:2000});
  assert.equal(f.record('SELECT count(*) n FROM historical_credit_inputs').n,3);
  assert.equal(f.run(sql.freeze),1); const snapshot = f.record(sql.status);
  assert.equal(snapshot.estimated_requests,6);
  f.add('A','2026-11-18'); f.add('A','2026-11-20',{version:'new',p:30,u:0});
  assert.equal(f.run(sql.freeze),0); assert.deepEqual(f.record(sql.status),snapshot);
});

test('one posting and its reversal preserve measured ledgers, devices, quotas and times, including repeated commands', t => {
  const f=setup(t); f.license('A'); f.license('B');
  f.add('A','2026-11-18'); f.add('A','2026-11-19',{p:1,u:1,billed:190000}); f.add('B','2026-11-20',{p:1,u:5,billed:11000});
  migrate(f.db,mig); const before=f.preserved();
  assert.equal(f.run(sql.apply),0); assert.equal(f.run(sql.freeze),1); assert.equal(f.run(sql.apply),1);
  assert.equal(f.run(sql.apply),0); assert.equal(f.run(sql.freeze),0);
  // (850*200 + 100*10 + 50*250 + 100*1000) = 283,500. On the mixed
  // day, the one unpriced request represents half the reference usage.
  assert.equal(f.record("SELECT historical_microcredits n FROM license_credit_totals WHERE license_id='A'").n,425250);
  assert.equal(f.record("SELECT historical_estimated_requests n FROM license_credit_totals WHERE license_id='A'").n,2);
  assert.deepEqual(f.record(sql.verify),{state:'applied',missing_days:0,missing_accounts:0,mismatched_days:0,mismatched_accounts:0});
  assert.deepEqual(f.preserved(),before);
  f.add('A','2026-11-19',{version:'new',p:5,u:0,billed:10000}); const afterNewCharge=f.preserved();
  assert.equal(f.run(sql.reverse),1); assert.equal(f.run(sql.reverse),0); assert.equal(f.run(sql.apply),0);
  assert.deepEqual(f.record(sql.verify),{state:'reversed',missing_days:0,missing_accounts:0,mismatched_days:0,mismatched_accounts:0});
  assert.deepEqual(f.preserved(),afterNewCharge);
  assert.equal(f.record('SELECT COUNT(*) n FROM historical_credit_adjustments').n,3);
});

test('all observed unpriced shares count, including small shares and high known fees; unsupported evidence stays visible', t => {
  const f=setup(t); f.license('A');
  f.add('A','2026-11-17'); f.add('A','2026-11-18',{p:3,u:2}); f.add('A','2026-11-19',{input:0});
  f.add('A','2026-11-20',{output:0}); f.add('A','2026-11-21',{read:1001});
  f.add('A','2026-11-22',{billed:600000,p:1,u:4}); f.add('A','2026-11-23',{version:'later'});
  f.add('A','2026-11-24',{p:5,u:0}); f.add('A','2026-11-25');
  migrate(f.db,mig); const pv=f.record(sql.preview); assert.equal(pv.account_days,3);
  assert.equal(pv.insufficient_days,3); assert.equal(pv.insufficient_requests,3); assert.equal(f.run(sql.freeze),1);
  const expected=[['2026-11-18',113400,2],['2026-11-22',226800,4],['2026-11-25',283500,1]];
  assert.deepEqual(f.db.prepare('SELECT * FROM historical_credit_adjustments ORDER BY usage_date').all()
    .map(row=>[row.usage_date,row.delta_microcredits,row.estimated_requests]),expected);
});

test('invariant failure rolls back both daily and lifetime display adjustments and campaign state', t => {
  const f=setup(t); f.license('A'); f.license('B'); f.add('A','2026-11-18'); f.add('B','2026-11-18');
  migrate(f.db,mig); f.run(sql.freeze);
  f.db.exec("CREATE TRIGGER simulate_failure BEFORE UPDATE OF historical_microcredits ON license_credit_totals WHEN NEW.license_id='B' BEGIN SELECT RAISE(ABORT,'test_failure'); END");
  assert.throws(()=>f.run(sql.apply),/test_failure/);
  assert.equal(f.record(sql.status).state,'frozen');
  assert.equal(f.record('SELECT SUM(historical_microcredits) n FROM license_credit_days').n,0);
  assert.equal(f.record('SELECT SUM(historical_microcredits) n FROM license_credit_totals').n,0);
  f.db.exec('DROP TRIGGER simulate_failure'); assert.equal(f.run(sql.apply),1);
});
