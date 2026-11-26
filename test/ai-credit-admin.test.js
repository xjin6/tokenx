'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../services/cloudflare/public/admin.js'),'utf8');
const context=vm.createContext({});
vm.runInContext(source.slice(source.indexOf('function aiCreditView('),source.indexOf('function aiCreditCell(')),context);
const view=usage=>context.aiCreditView(usage);
vm.runInContext(source.slice(source.indexOf('function creditCoverage('),source.indexOf('function creditMetric(')),context);

test('the historical add-on is visible even on an otherwise fully unpriced day',()=>{
  const day={estimatedCredits:42,historicalEstimateCredits:42,historicalEstimatedRequests:8,
    reportedRequests:8,pricedRequests:0,unpricedRequests:8};
  assert.equal(view(day).text,'42');
  assert.equal(context.creditCoverage(day),'Historical estimate');
  assert.match(view(day).title,/reporting only/);
  assert.doesNotMatch(view(day).title,/excluded/);
  const mixed={...day,historicalEstimatedRequests:6};
  assert.equal(context.creditCoverage(mixed),'Partial');
  assert.match(view(mixed).title,/2 requests are excluded/);
});

test('the report distinguishes comparable model estimates until official settlement',()=>{
  const pending={estimatedCredits:12.5,reportedRequests:2,pricedRequests:2,provisionalCredits:8,provisionalRequests:1};
  assert.equal(context.creditCoverage(pending),'Provisional');
  assert.match(view(pending).title,/1 request priced at published rates/);
  assert.match(view(pending).title,/8 credits/);
  assert.equal(context.creditCoverage({...pending,provisionalRequests:0}),'Estimated');
});

test('credit display distinguishes unreported, unpriced, and a reported zero',()=>{
  assert.equal(view(undefined).text,'—');
  assert.match(view({estimatedCredits:0,reportedRequests:0}).title,/No AI usage reported/);
  const unknown=view({estimatedCredits:null,reportedRequests:3,pricedRequests:0,unpricedRequests:3});
  assert.equal(unknown.text,'—');assert.equal(unknown.partial,true);assert.match(unknown.title,/No estimate available/);
  const zero=view({estimatedCredits:0,reportedRequests:1,pricedRequests:1,unpricedRequests:0});
  assert.equal(zero.text,'0');assert.equal(zero.partial,false);assert.match(zero.title,/1 request priced/);
});

test('partial credits identify excluded requests instead of presenting a complete total',()=>{
  const partial=view({estimatedCredits:1248.7325,reportedRequests:87,pricedRequests:84,unpricedRequests:3});
  assert.equal(partial.text,'1,248.73');assert.equal(partial.partial,true);
  assert.match(partial.title,/1,248.7325/);assert.match(partial.title,/3 requests are excluded/);
  for(const invalid of [null,undefined,NaN,Infinity,-1,'15'])assert.equal(view({estimatedCredits:invalid,reportedRequests:2,pricedRequests:2}).text,'—');
});

test('small nonzero estimates do not round to zero; large amounts retain exact accessible values',()=>{
  assert.equal(view({estimatedCredits:0.001,reportedRequests:1,pricedRequests:1}).text,'< 0.01');
  const large=view({estimatedCredits:1234567.891234,reportedRequests:500,pricedRequests:500});
  assert.equal(large.text,'1.23M');assert.match(large.title,/1,234,567.891234/);
});

test('known input/output with missing cache breakdown remains explicitly partial',()=>{
  const incomplete=view({estimatedCredits:15.5,reportedRequests:3,pricedRequests:3,unpricedRequests:0,incompleteRequests:2});
  assert.equal(incomplete.text,'15.5');assert.equal(incomplete.partial,true);
  assert.match(incomplete.title,/2 priced requests have incomplete cache details/);
  assert.match(incomplete.title,/treated as ordinary input/);
  assert.doesNotMatch(incomplete.title,/excluded/);
  const mixed=view({estimatedCredits:20,reportedRequests:5,pricedRequests:3,unpricedRequests:2,incompleteRequests:1});
  assert.match(mixed.title,/2 requests are excluded/);assert.match(mixed.title,/1 priced request has incomplete cache details/);
});
