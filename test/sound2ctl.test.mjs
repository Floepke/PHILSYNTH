// Run: node test/sound2ctl.test.mjs   (SOUND2CTL kernel: Audio Rate)
import assert from 'node:assert/strict';

globalThis.sampleRate = 48000;
const { default: Sound2Ctl, RATE_MAX } = await import('../src/modules/sound2ctl.dsp.js');
const { getModule } = await import('../src/modules/index.js');

const near = (a, b, msg, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);
// one block whose sample i is f(i) (both channels)
const block = (f) => { const L = Float32Array.from({ length: 128 }, (_, i) => f(i)); return [[L, L]]; };
const ramp = (start) => block((i) => ((start + i) % 1000) / 1000); // distinct value per sample

// defaults: unchanged behaviour (the last sample of every block, no smoothing)
const def = getModule('SOUND2CTL');
const ids = def.params.map((p) => p.id);
assert.deepEqual(ids.slice(-4), ['outController', 'outMin', 'outMax', 'outSmooth'], 'Out block last');
assert.equal(def.params.find((p) => p.id === 'rate').default, RATE_MAX, 'Audio Rate defaults to max');
assert.equal(def.params.some((p) => p.id === 'smooth'), false, 'source smoothing is removed');
{
    const k = new Sound2Ctl();
    for (let b = 0; b < 5; b++) {
        const ins = ramp(b * 128);
        k.process(ins);
        near(k.value, (Math.fround(ins[0][0][127]) + 1) / 2, `block ${b}: last sample`);
    }
    k.process([[]]);
    assert.equal(k.value, 0.5, 'no input = zero voltage');
    k.process(block(() => 4));
    assert.equal(k.value, 1, 'clamped');
}
// also at 44.1 kHz the max rate takes the last sample of each block
{
    globalThis.sampleRate = 44100;
    const k = new Sound2Ctl();
    const ins = ramp(300);
    k.process(ins);
    near(k.value, (ins[0][0][127] + 1) / 2, '44.1 kHz: last sample');
    globalThis.sampleRate = 48000;
}

// 1 Hz: a value right away, then held for one second (375 blocks), then the next one
{
    const k = new Sound2Ctl();
    k.param('rate', 1);
    k.process(block(() => 0.5));
    near(k.value, 0.75, 'first block samples immediately');
    let blocks = 1;
    while (blocks < 375) { k.process(block(() => -1)); blocks++; near(k.value, 0.75, `held at block ${blocks}`); }
    k.process(block(() => -1)); // samples 48000..48127: the tick at sample 48000 (index 0)
    near(k.value, 0, 'next value after one second');
}

console.log('sound2ctl tests passed');
