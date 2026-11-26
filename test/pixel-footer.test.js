const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../assets/ui.html'), 'utf8');
const start = source.indexOf('(function(){\n  var host=');
const end = source.indexOf('\n})();', start) + '\n})();'.length;

test('pixel backing store follows the drawn canvas, excluding the padded footer at every display scale', () => {
  assert.ok(start >= 0 && end > start);
  for (const dpr of [1, 1.25, 1.5, 2]) {
    const transforms = [];
    const context2d = { clearRect() {}, fillRect() {}, setTransform: (...args) => transforms.push(args) };
    const canvas = { getContext: () => context2d, getBoundingClientRect: () => ({width:336,height:64}) };
    const host = { querySelector() {}, getBoundingClientRect: () => ({width:336,height:80}), getAttribute: () => 'active' };
    let resolutionChanged;
    const context = vm.createContext({
      window: { devicePixelRatio:dpr, matchMedia:() => ({matches:true}), addEventListener() {} },
      document: {hidden:true, documentElement:{}, getElementById:id => id==='dx'?host:canvas, addEventListener() {}},
      matchMedia: query => query.startsWith('(resolution:')
        ? { addEventListener(_, callback) { resolutionChanged=callback; }, removeEventListener() {} }
        : {matches:true},
      getComputedStyle: () => ({getPropertyValue:() => '#58a6ff'}),
      requestAnimationFrame() { throw Error('Reduced motion must stay static'); }, cancelAnimationFrame() {},
    });
    vm.runInContext(source.slice(start,end),context);
    assert.equal(canvas.width,336*dpr);
    assert.equal(canvas.height,64*dpr);
    assert.deepEqual(transforms.at(-1),[dpr,0,0,dpr,0,0]);
    for (const changedDpr of [3,1.5,1.25,1]) {
      context.window.devicePixelRatio=changedDpr;
      resolutionChanged();
      assert.equal(canvas.width,336*Math.min(2,changedDpr));
      assert.equal(canvas.height,64*Math.min(2,changedDpr));
    }
  }
});
