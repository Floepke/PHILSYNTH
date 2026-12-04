// Run: node test/params.test.mjs   (controller value math: wheel nudging)
import assert from 'node:assert/strict';
import { nudge, wheelNotches, toNorm, fromNorm, wheelAccumulator, wheelDelta, isTrackpadScroll, snapNearest, snapStep, controllerAt, controllerNumber, pctNum } from '../src/params.js';

{
    const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'MacIntel' } });
        const scroll = { deltaX: 6, deltaY: 12, deltaMode: 0, wheelDeltaY: -36 };
        assert.equal(isTrackpadScroll(scroll), true, 'precise macOS scrolling pans');
        assert.equal(isTrackpadScroll({ ...scroll, deltaY: 100, wheelDeltaY: -300 }), true, 'fast trackpad scrolling still pans');
        assert.equal(isTrackpadScroll({ ...scroll, deltaY: 0, wheelDeltaX: -18 }), true, 'horizontal-only gestures pan');
        for (const [deltaY, wheelDeltaY] of [[0.8, -2], [2.4, -7], [5.6, -16], [-3.75, 11], [80.8, -242]]) {
            assert.equal(isTrackpadScroll({ deltaX: 0, deltaY, deltaMode: 0, wheelDeltaY }), true,
                'integer-truncated Chromium legacy deltas still identify precise scrolling');
        }
        assert.equal(isTrackpadScroll({ deltaX: 64, deltaY: 0.125, deltaMode: 0, wheelDeltaX: -192, wheelDeltaY: 0 }), true,
            'a tiny vertical component does not mask horizontal trackpad scrolling');
        assert.equal(isTrackpadScroll({ deltaX: 0, deltaY: 4, deltaMode: 0 }), true, 'small pixel deltas work without legacy fields');
        for (const event of [
            { ...scroll, wheelDeltaY: -120 },
            { ...scroll, deltaX: 0, deltaY: 4, wheelDeltaY: -120 },
            { ...scroll, deltaMode: 1 },
            { ...scroll, ctrlKey: true },
            { ...scroll, metaKey: true },
            { deltaX: NaN, deltaY: Infinity, deltaMode: 0 },
            { deltaX: 0, deltaY: 0, deltaMode: 0 },
        ]) assert.equal(isTrackpadScroll(event), false, 'mouse wheels, pinch and invalid deltas are not trackpad scrolling');
        globalThis.navigator.platform = 'Win32';
        assert.equal(isTrackpadScroll(scroll), false, 'other platforms retain their wheel behavior');
    } finally {
        if (navigator) Object.defineProperty(globalThis, 'navigator', navigator);
        else delete globalThis.navigator;
    }
}

const numbered = [{ id: 'native' }, { id: 'mapped', number: 11 }, { id: 'second', number: 12 }];
assert.deepEqual(numbered.map(controllerNumber), [0, 11, 12]);
assert.equal(controllerAt(numbered, 0), numbered[0]);
assert.equal(controllerAt(numbered, 11), numbered[1]);
assert.equal(controllerAt(numbered, 12), numbered[2]);
for (let n = 1; n <= 10; n++) assert.equal(controllerAt(numbered, n), undefined);
assert.equal(controllerAt([], 0), undefined);

const lin = { min: 0, max: 1, step: 0.01 };
const amp = { min: 0, max: 4, step: 0.01 };
const opts = { min: 0, max: 3, step: 1, options: ['a', 'b', 'c', 'd'] };
const seed = { min: 1, max: 999, step: 1 };
const log = { min: 20, max: 20000, scale: 'log' };
const pan = { min: -1, max: 1, step: 0.01 };
const free = { min: 0, max: 10 };

// one notch = 1 % of the slider, Shift = 0.1 %
assert.equal(nudge(lin, 0.5, 1), 0.51);
assert.equal(nudge(lin, 0.5, -1), 0.49);
assert.equal(nudge(amp, 1, 1), 1.04);
assert.ok(Math.abs(nudge(free, 5, 1, true) - 5.01) < 1e-9);
assert.ok(Math.abs(nudge(free, 5, 0.5) - 5.05) < 1e-9, 'trackpad: fractional notches');

// stepped controllers always move at least one step (fine steps would round to nothing)
assert.equal(nudge(amp, 1, 1, true), 1.01);
assert.equal(nudge(opts, 1, 1), 2);
assert.equal(nudge(opts, 1, -1), 0);
assert.equal(nudge(opts, 1, 1, true), 2);
assert.equal(nudge(seed, 1, 1), 11, '1 % of 1..999');
assert.equal(nudge(seed, 500, 1, true), 501, 'fine: one step');

// Alt/Option = extra fine: 0.01 % of the slider per notch (0.01 % steps of a 0..1 controller)
const pct = { min: 0, max: 1, step: 0.0001 };
assert.equal(nudge(pct, 0.5, 1), 0.51);
assert.equal(nudge(pct, 0.5, 1, true), 0.501);
assert.equal(nudge(pct, 0.5, 1, 'extra'), 0.5001);
assert.equal(nudge(pct, 0.5, -3, 'extra'), 0.4997);
assert.deepEqual([0, 73, 73.5, 73.45, 73.456, -0.001, 99.999].map(pctNum), ['0', '73', '73.5', '73.45', '73.46', '0', '100']);

// clamped at the ends
assert.equal(nudge(opts, 3, 1), 3);
assert.equal(nudge(opts, 0, -1), 0);
assert.equal(nudge(lin, 1, 5), 1);
assert.equal(nudge(pan, -1, -1), -1);
assert.equal(nudge(log, 20000, 1), 20000);

// log controllers move 1 % of the slider, i.e. a constant ratio
const a = nudge(log, 100, 1);
const b = nudge(log, 1000, 1);
assert.ok(Math.abs(a / 100 - b / 1000) < 1e-9);
assert.ok(Math.abs(toNorm(log, a) - toNorm(log, 100) - 0.01) < 1e-9);

assert.equal(nudge(lin, 0.5, 0), 0.5);

// wheel deltas: up = positive; a mouse wheel click is exactly one notch in every browser
assert.equal(wheelNotches(-100, 0), 1); // Chrome
assert.equal(wheelNotches(120, 0), -1); // Chrome, some mice
assert.equal(wheelNotches(-3, 1), 1); // Firefox, line mode
assert.equal(wheelNotches(-48, 0), 1); // Firefox, pixel mode
assert.equal(wheelNotches(-300, 0), 3); // fast spin
assert.equal(wheelNotches(-1, 2), 1); // page mode
assert.ok(Math.abs(wheelNotches(-10, 0) - 0.1) < 1e-9, 'trackpad: small fractional deltas');

// macOS: a slow mouse-wheel click arrives as a tiny pixel delta; after a pause it is a whole notch
{
    const ev = (timeStamp, deltaY) => ({ timeStamp, deltaY, deltaMode: 0 });
    const stepped = wheelAccumulator({ whole: true });
    assert.equal(stepped(ev(0, -4)), 1, 'slow click: one step up');
    assert.equal(stepped(ev(400, -4)), 1, 'the next slow click too');
    assert.equal(stepped(ev(800, 4)), -1, 'and down');
    // a trackpad stream (16 ms apart): the first event moves, the rest adds up
    const pad = wheelAccumulator({ whole: true });
    const got = [];
    for (let i = 0; i < 30; i++) got.push(pad(ev(2000 + i * 16, -5)));
    assert.equal(got[0], 1);
    assert.equal(got.reduce((a, b) => a + b, 0), 1 + Math.trunc(29 * 0.05 + 1e-9), 'small deltas accumulate');
    // continuous controllers get fractions during a stream, a whole notch after a pause
    const cont = wheelAccumulator();
    assert.equal(cont(ev(0, -3)), 1);
    assert.ok(Math.abs(cont(ev(16, -3)) - 0.03) < 1e-9);
    assert.equal(cont(ev(500, 100)), -1, 'mouse notch');
    // one click delivered as a burst of notch-sized events (Wayland): stepped widgets move once
    const burst = wheelAccumulator({ whole: true });
    assert.equal(burst(ev(0, 120)), -1);
    assert.equal(burst(ev(2, 120)), 0, 'the duplicate of the same click is dropped');
    assert.equal(burst(ev(5, 60)), 0);
    assert.equal(burst(ev(120, 120)), -1, 'the next click steps again');
    assert.equal(burst(ev(180, -100)), 1, 'and back up');
    const pad2 = wheelAccumulator({ whole: true });
    let sum = 0;
    for (let i = 0; i < 60; i++) sum += pad2(ev(i * 8, -5));
    assert.equal(sum, 1 + Math.trunc(59 * 0.05 + 1e-9), 'a 120 Hz trackpad stream still adds up');
}

// wheelStep: a fixed amount per wheel click (the Output's BPM moves 1 BPM per click)
{
    const { nudge: nudgeBy } = await import('../src/params.js');
    const { getModule } = await import('../src/modules/index.js');
    const bpm = getModule('OUT').params.find((x) => x.id === 'bpm');
    assert.equal(bpm.wheelStep, 1);
    assert.equal(nudgeBy(bpm, 120, 1), 121, 'one click up = +1 BPM');
    assert.equal(nudgeBy(bpm, 120, -3), 117);
    assert.equal(nudgeBy(bpm, 120, 1, true), 121, 'Shift: still 1 BPM');
    assert.equal(nudgeBy(bpm, 1000, 1), 1000, 'clamped to the range');
    assert.equal(fromNorm(bpm, toNorm(bpm, 120.254)), 120.25, 'BPM drag rounds to hundredths');
    assert.equal(nudgeBy(bpm, 120.25, 1), 121.25, 'wheel preserves the fractional BPM');
    assert.equal(nudgeBy(bpm, 120.25, -1, 'extra'), 119.25, 'fine wheel still subtracts one BPM');
    assert.equal(nudgeBy(bpm, 999.75, 1), 1000);
    assert.equal(nudgeBy(bpm, 20.25, -1), 20);
    assert.deepEqual([120, 120.5, 120.25].map(bpm.format), ['120', '120.5', '120.25']);
    // REVERB Seed: one seed per click
    const reverbSeed = getModule('REVERB').params.find((x) => x.id === 'seed');
    assert.equal(nudgeBy(reverbSeed, 1, 1), 2);
    assert.equal(nudgeBy(reverbSeed, 500, -1), 499);
    assert.equal(nudgeBy(reverbSeed, 999, 1), 999);
}
// fixed snap values (e.g. synced LFO Frequency): nearest on the slider, whole clicks along the list
{
    const list = [0.25, 0.5, 1, 2, 4];
    assert.equal(snapNearest(log, [100, 1000, 10000], 300), 100, 'log: nearest by ratio');
    assert.equal(snapNearest(log, [100, 1000, 10000], 330), 1000);
    assert.equal(snapStep(list, 1, 1), 2);
    assert.equal(snapStep(list, 1, -1), 0.5);
    assert.equal(snapStep(list, 1.5, 1), 2, 'between entries: the next one up');
    assert.equal(snapStep(list, 1.5, -1), 1, 'and down');
    assert.equal(snapStep(list, 4, 3), 4, 'clamped');
    assert.equal(snapStep(list, 0.1, 1), 0.25);
    assert.equal(snapStep(list, 9, -1), 4);
    assert.equal(snapStep(list, 0.25, -2), 0.25);
}
// Firefox can deliver non-finite wheel deltas; they must not poison views or values (NaN%).
assert.ok(wheelNotches(NaN, 0) === 0 && wheelNotches(undefined, 1) === 0);
assert.deepEqual(wheelDelta({ deltaX: NaN, deltaY: undefined, deltaMode: 1 }), { dx: 0, dy: 0, mode: 1 });
assert.equal(wheelDelta({ deltaX: 3, deltaY: -40, deltaMode: 0 }).dy, -40);

console.log('all params tests passed');

// Sequencer views clamp scroll positions; NaN must land on the lower bound, not stick.
const { clamp } = await import('../src/seq/surface.js');
assert.equal(clamp(NaN, 0, 10), 0);
assert.equal(clamp(12, 0, 10), 10);
