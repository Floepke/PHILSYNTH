import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadKernel } from './kernelproc.mjs';
import { circlePoint, defaultVowels, formantState, vowelWeights, vowelBands } from '../src/modules/formantmap.js';
import { PatchRuntime } from '../src/patch.js';
import { dspTestHost } from './dsphost.mjs';
import { instantiateDsp, wasmKernels } from '../src/dsp/wasm.js';

const SR = 48000;
const Proc = await loadKernel('formant.dsp.js', SR);
const block = () => [[new Float32Array(128), new Float32Array(128)]];
const near = (a, b, tol, message) => assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} vs ${b}`);
const make = (params = {}) => {
    const k = new Proc();
    for (const [id, value] of Object.entries(params)) k.param(id, value);
    return k;
};
const points = defaultVowels().points;

// Equal distances, boundary projection, focus and collision behaviour.
{
    const w = vowelWeights(points, 0, 0, 4);
    w.forEach((v) => near(v, 0.2, 1e-12, 'centre blends equally'));
    const broad = vowelWeights(points, 0, 0.5, 1);
    const focused = vowelWeights(points, 0, 0.5, 8);
    assert.ok(focused[0] > broad[0] + 0.3, 'focus localizes influence');
    near(circlePoint(1, 1)[0], Math.SQRT1_2, 1e-12, 'radial projection');
    assert.deepEqual(vowelWeights(points, 0, 4, 4), vowelWeights(points, 0, 1, 4));
    const together = points.map((p) => [...p]);
    together[0] = together[3] = [0, 0];
    for (const [x, y] of [[0, 0], [0.01, 0.01], [0.6, -0.3]]) {
        const weights = vowelWeights(together, x, y, 8);
        near(weights[0], weights[3], 1e-15, 'overlapping vowels share influence everywhere');
        near(weights.reduce((a, b) => a + b), 1, 1e-12, 'normalized weights');
    }
    const bands = vowelBands(vowelWeights(together, 0, 0, 8), 0, 0, 1);
    near(bands[0], Math.sqrt(600 * 400), 1e-6, 'overlap morphs frequency, not two filter banks');
    near(bands[2], Math.sqrt(60 * 40), 1e-6, 'bandwidth morphs logarithmically');
    const allTogether = Array.from({ length: 5 }, () => [0, 0]);
    assert.deepEqual([...vowelWeights(allTogether, 0, 0, 8)], Array(5).fill(0.2));
    const before = vowelWeights(together, 0.001, 0, 8);
    together[0] = [0.00001, 0];
    const after = vowelWeights(together, 0.001, 0, 8);
    assert.ok(Math.max(...after.map((v, i) => Math.abs(v - before[i]))) < 0.001, 'collisions remain continuous');
    const normalized = formantState({ points: Array.from({ length: 5 }, () => [3, 4]) });
    normalized.points.forEach(([x, y]) => near(Math.hypot(x, y), 1, 1e-12, 'imported points stay inside'));
    assert.throws(() => formantState({ points: [[NaN, 0]] }), /FORMANT/);
    assert.throws(() => formantState({ points: Array(5).fill([Infinity, 0]) }), /FORMANT/);
}

function gainDb(params, freq) {
    const k = make(params);
    let inputEnergy = 0, outputEnergy = 0, sample = 0;
    for (let b = 0; b < 160; b++) {
        const src = Float32Array.from({ length: 128 }, () => 0.1 * Math.sin(2 * Math.PI * freq * sample++ / SR));
        const out = block();
        k.process([[src]], out);
        if (b > 80) for (let i = 0; i < 128; i++) {
            inputEnergy += src[i] ** 2;
            outputEnergy += out[0][0][i] ** 2;
        }
    }
    return 10 * Math.log10(outputEnergy / inputEnergy);
}

{
    const a = { x: points[0][0], y: points[0][1], character: 0 };
    const i = { x: points[2][0], y: points[2][1], character: 1 };
    assert.ok(gainDb(a, 600) - gainDb(a, 5000) > 20, 'A has strong spectral selectivity');
    assert.ok(gainDb(i, 270) - gainDb(i, 800) > 15, 'I moves the first formant down');
    assert.ok(gainDb({ ...a, shift: 12 }, 1200) - gainDb(a, 1200) > 12, 'shift moves the resonances');
    assert.ok(gainDb({ ...a, bandwidth: 3 }, 800) - gainDb({ ...a, bandwidth: 0.4 }, 800) > 8, 'bandwidth changes the skirts');
    assert.ok(gainDb({ ...a, character: 1 }, 800) - gainDb(a, 800) > 8, 'character changes the recipe');
    near(gainDb({ ...a, level: -6 }, 600) - gainDb(a, 600), -6, 0.01, 'output gain');
}

// Glide slows an audible formant transition rather than delaying the input audio.
{
    const fast = make({ x: 0, y: 1, character: 0, glide: 0 });
    const slow = make({ x: 0, y: 1, character: 0, glide: 200 });
    let sample = 0, fastEnergy = 0, slowEnergy = 0;
    for (let b = 0; b < 100; b++) {
        if (b === 60) { fast.param('shift', 12); slow.param('shift', 12); }
        const src = Float32Array.from({ length: 128 }, () => 0.1 * Math.sin(2 * Math.PI * 1200 * sample++ / SR));
        const a = block(), z = block();
        fast.process([[src]], a);
        slow.process([[src]], z);
        if (b >= 75 && b < 80) for (let i = 0; i < 128; i++) {
            fastEnergy += a[0][0][i] ** 2;
            slowEnergy += z[0][0][i] ** 2;
        }
    }
    assert.ok(fastEnergy > slowEnergy * 4, 'long glide reaches the new resonance more slowly');
}

// Dry bypass is exact, mono is upmixed, stereo memories are independent, tails and panic work.
{
    const k = make({ mix: 0, drive: 24 });
    const src = Float32Array.from({ length: 128 }, (_, i) => Math.sin(i / 10) * 0.3);
    const out = block();
    k.process([[src]], out);
    assert.deepEqual(out[0][0], src, 'dry bypass is unaffected by drive or filtering');
    assert.deepEqual(out[0][1], src, 'mono upmix');
    const stereo = make();
    const impulse = new Float32Array(128);
    impulse[0] = 0.5;
    stereo.process([[impulse, new Float32Array(128)]], out);
    assert.ok(out[0][0].some((v) => Math.abs(v) > 0.001));
    assert.ok(out[0][1].every((v) => Math.abs(v) < 1e-15), 'no stereo crosstalk');
    assert.equal(stereo.process([[]], out), true, 'tail rings without input');
    let blocks = 0;
    while (stereo.process([[]], out)) assert.ok(++blocks < 2000, 'tail eventually stops');
    assert.ok(out[0][0].every((v) => v === 0), 'silent tail clears the output');
    assert.equal(stereo.process([], out), false);
    stereo.process([[impulse]], out);
    stereo.panic();
    assert.equal(stereo.process([], block()), false, 'panic clears resonators');
}

// Fast extreme automation stays finite across sample rates, including single-sample processing.
for (const sr of [22050, 44100, 48000, 96000]) {
    globalThis.sampleRate = sr;
    const k = make({ glide: 0, drive: 24, bandwidth: 0.4 });
    let peak = 0;
    for (let b = 0; b < 120; b++) {
        for (const [id, v] of Object.entries({
            x: Math.sin(b * 0.3), y: Math.cos(b * 0.7), shift: b % 2 ? 12 : -12,
            character: b % 2, focus: b % 2 ? 1 : 8, bandwidth: b % 2 ? 0.4 : 3,
        })) k.param(id, v);
        const src = Float32Array.from({ length: 128 }, (_, i) => Math.sin((b * 128 + i) * 7.123));
        const out = block();
        k.process([[src]], out);
        for (const channel of out[0]) for (const value of channel) {
            assert.ok(Number.isFinite(value), `finite at ${sr} Hz`);
            peak = Math.max(peak, Math.abs(value));
        }
    }
    assert.ok(peak < 20, `bounded modulation at ${sr} Hz: ${peak}`);
    const out = [[new Float32Array(1), new Float32Array(1)]];
    for (let n = 0; n < 128; n++) k.process([[Float32Array.of(0.1)]], out);
    assert.ok(out[0][0].every(Number.isFinite));
}
globalThis.sampleRate = SR;

// The Wasm twin follows marker edits, automation, mono/stereo input, tails and panic.
for (const sr of [22050, 44100, 48000, 96000]) {
    globalThis.sampleRate = sr;
    const { kernels } = wasmKernels(instantiateDsp(readFileSync(new URL('../src/dsp/modsynth.wasm', import.meta.url))), sr);
    const js = make();
    const wa = new kernels.formant();
    const send = (m) => { js.message(m); wa.message(m); };
    const markers = defaultVowels();
    markers.points[0] = markers.points[3] = [0.2, 0.3];
    send({ type: 'vowels', state: markers });
    assert.throws(() => wa.message({ type: 'vowels', state: { points: [[NaN, 0]] } }), /FORMANT/);
    let worst = 0;
    for (let b = 0; b < 360; b++) {
        if (b < 100) {
            for (const [id, value] of Object.entries({
                x: Math.sin(b * 0.3), y: Math.cos(b * 0.7), shift: b % 2 ? 12 : -12,
                character: b % 2, focus: b % 2 ? 1 : 8, bandwidth: b % 2 ? 0.4 : 3,
                drive: b % 2 ? 24 : 0, glide: b % 2 ? 0 : 200, mix: b % 2 ? 0.3 : 1, level: b % 2 ? -6 : 3,
            })) send({ type: 'param', id, value });
        }
        if (b === 50) send({ type: 'vowels', state: defaultVowels() });
        if (b === 250) { js.panic(); wa.panic(); }
        const n = b % 17 === 0 ? 1 : 128;
        const left = Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((b * 128 + i) * 0.17));
        const right = Float32Array.from({ length: n }, (_, i) => 0.2 * Math.cos((b * 128 + i) * 0.11));
        const inputs = b < 100 || b >= 260 ? [b % 2 ? [left] : [left, right]] : [[]];
        const outJ = [[new Float32Array(n), new Float32Array(n)]];
        const outW = [[new Float32Array(n), new Float32Array(n)]];
        const liveJ = js.process(inputs, outJ) !== false;
        const liveW = wa.process(inputs, outW) !== false;
        assert.equal(liveW, liveJ, `same silence at ${sr} Hz, block ${b}`);
        if (liveJ) for (let ch = 0; ch < 2; ch++) for (let i = 0; i < n; i++) {
            assert.ok(Number.isFinite(outW[0][ch][i]), `finite Wasm output at ${sr} Hz`);
            worst = Math.max(worst, Math.abs(outJ[0][ch][i] - outW[0][ch][i]));
        }
    }
    assert.ok(worst < 1e-5, `FORMANT Wasm parity at ${sr} Hz: ${worst}`);
    wa.destroy();
}
globalThis.sampleRate = SR;

// Module state, copies, control cables and real mixed JS/Wasm rendering.
for (const native of [false, true]) {
    const opts = native ? wasmKernels(instantiateDsp(readFileSync(new URL('../src/dsp/modsynth.wasm', import.meta.url))), SR) : undefined;
    const T = dspTestHost(opts);
    const engine = { ctx: { currentTime: 0 }, dsp: T.dsp };
    const root = await PatchRuntime.create(engine, T.dsp.destination);
    const osc = await root.addModule('OSC', { values: { wave: 2, sustain: 1 } });
    const f = await root.addModule('FORMANT');
    assert.ok(root.connect(osc.id, f.id) && root.connect(f.id, 0));
    const custom = defaultVowels();
    custom.points[0] = [0.2, 0.3];
    custom.points[3] = [0.2, 0.3];
    root.setState(f.id, custom);
    root.setParam(f.id, 'x', 0.2);
    root.setParam(f.id, 'y', 0.3);
    if (!native) assert.deepEqual(T.kernel(f.inst.node).points, f.state.points, 'state reaches audio kernel');
    assert.equal(!!T.kernel(f.inst.node).constructor.wasm, native, 'FORMANT uses selected backend');
    osc.inst.node.send({ type: 'noteOn', id: 1, pitch: 48, velocity: 0.8 });
    const result = T.render(32);
    if (native) assert.ok(T.graph.prog, 'FORMANT permits native graph rendering');
    assert.ok(result.L.some((v) => Math.abs(v) > 1e-5), `audible graph with native=${native}`);
    assert.ok(result.L.every(Number.isFinite));
    const saved = JSON.parse(JSON.stringify(root.toJSON()));
    const copy = await PatchRuntime.create(engine, T.dsp.destination);
    await copy.load(saved);
    const reloaded = copy.modules.get(f.id);
    assert.deepEqual(reloaded.state, f.state, 'marker layout survives serialization');
    assert.equal(reloaded.values.x, 0.2);
    const duplicate = await root.duplicate(f.id);
    const changed = formantState(duplicate.state);
    changed.points[0] = [-0.5, 0];
    root.setState(duplicate.id, changed);
    assert.deepEqual(f.state.points[0], [0.2, 0.3], 'duplicate edits are independent');
    const lfo = await root.addModule('LFO');
    root.setParam(lfo.id, 'outController', 0);
    assert.ok(root.connect(lfo.id, f.id));
    T.render(32);
    assert.notEqual(f.values.x, 0.2, 'normal control cables drive X');
    copy.destroy();
    root.destroy();
}

console.log('formant tests passed');
