// Run: node test/grid.test.mjs   (patcher Snap to Grid)
import assert from 'node:assert/strict';
import { GRID, snapToGrid, snapModuleAxis } from '../src/grid.js';

assert.equal(GRID, 10, 'a quarter of a module high');
assert.equal(snapToGrid(0), 0);
assert.equal(snapToGrid(4), 0);
assert.equal(snapToGrid(5), 10);
assert.equal(snapToGrid(9), 10);
assert.equal(snapToGrid(10), 10);
assert.equal(snapToGrid(61), 60);
assert.equal(snapToGrid(-6), -10, 'left / above the origin too');
assert.equal(snapToGrid(-4) + 0, 0);
assert.equal(snapToGrid(61.4, false), 61, 'off: whole pixels, as before');
assert.equal(snapModuleAxis(73, 113), 73.5, 'odd widths snap their exact center');
assert.equal(snapModuleAxis(-53, 141.25), -50.625, 'fractional widths and negative positions');
assert.equal(snapModuleAxis(17, 40), 20, 'vertical center snaps too');
assert.equal(snapModuleAxis(61.4, 113, false), 61, 'disabled snapping preserves pixel rounding');
console.log('grid tests passed');
