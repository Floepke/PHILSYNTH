// Run: node test/wasm.test.mjs   (C++ kernels in src/dsp/modsynth.wasm vs their JS twins)
// Rebuild the .wasm first after changing cpp/: npm run build:wasm
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PatchRuntime } from '../src/patch.js';
import { addImage, addSample } from '../src/samples.js';
import { createRecordingBuffer, RecordingBuffer } from '../src/audioeditor/recordingbuffer.js';
import { SPECTRA_SAMPLE_SECONDS } from '../src/modules/spectra.sample.js';

globalThis.sampleRate = 48000;
const { KERNELS } = await import('../src/dsp/kernels.js');
const { instantiateDsp, wasmKernels, SPECS } = await import('../src/dsp/wasm.js');
const { getModule } = await import('../src/modules/index.js');
const { dspTestHost } = await import('./dsphost.mjs');

const bytes = readFileSync(new URL('../src/dsp/modsynth.wasm', import.meta.url));
const x = instantiateDsp(bytes);
const { heap, kernels: WASM } = wasmKernels(x, 48000);
assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(bytes)), [], 'no imports');
assert.deepEqual(
    Object.keys(KERNELS).filter(kind => kind !== 'none' && !WASM[kind]),
    [],
    'every processing kernel has a Wasm implementation',
);

// Recording a native-only branch does not route it to the master or disable native rendering.
{
    const { dsp, graph, render } = dspTestHost({ kernels: WASM, heap });
    const src = dsp.create('osc');
    const tap = dsp.create('bus');
    src.connect(tap);
    src.send({ type: 'noteOn', id: 1, pitch: 60, velocity: 1 });
    const settings = createRecordingBuffer(257, 2);
    const recorded = new RecordingBuffer(settings);
    dsp.post(['record', tap.h, settings]);
    const out = render();
    assert.ok(graph.prog, 'recording retains native graph rendering');
    assert.ok(out.L.every((v) => v === 0));
    const block = [new Float32Array(128), new Float32Array(128)];
    assert.equal(recorded.read(block), 128);
    assert.deepEqual(block[0], graph.nodes.get(tap.h).outs[0][0]);
    assert.ok(block[0].some((v) => v !== 0));
    tap.destroy();
    src.destroy();
}

// SOUND2CTL reads native audio buffers while the graph stays on the native render path.
{
    const { dsp, graph, render } = dspTestHost({ kernels: WASM, heap });
    const src = dsp.create('osc');
    const ctl = dsp.create('sound2ctl');
    const target = dsp.create('amp');
    src.connect(dsp.destination);
    src.connect(ctl);
    src.send({ type: 'noteOn', id: 1, pitch: 60, velocity: 1 });
    render();
    assert.ok(graph.prog, 'native render without audio-control routes');
    let applied;
    target.onMod = (_id, value) => { applied = value; };
    ctl.routes([{ to: target.h, id: 'amp', min: 0, max: 4 }]);
    render();
    assert.ok(graph.prog, 'native render for audio conversion');
    const [left, right] = graph.nodes.get(src.h).outs[0];
    const voltage = 0.5 * (left[127] + right[127]);
    assert.ok(Math.abs(applied - 2 * (Math.max(-1, Math.min(1, voltage)) + 1)) < 1e-6, 'final signed sample, not peak or envelope');
    ctl.routes([]);
    render();
    assert.ok(graph.prog, 'native rendering restored after removing routes');
    src.destroy(); ctl.destroy(); target.destroy();
}

// Audio-rate sampling agrees with the JavaScript fallback across changing inputs.
for (const rate of [48000, 1, 123]) {
    const js = new KERNELS.sound2ctl();
    const wa = new WASM.sound2ctl();
    for (const k of [js, wa]) k.param('rate', rate);
    const out = [[new Float32Array(128), new Float32Array(128)]];
    for (let b = 0; b < 400; b++) {
        const input = b % 13 === 0 ? [[]] : [[
            Float32Array.from({ length: 128 }, (_, i) => Math.sin((b * 128 + i) * 0.017)),
            Float32Array.from({ length: 128 }, (_, i) => Math.cos((b * 128 + i) * 0.023)),
        ]];
        js.process(input, out);
        wa.process(input, out);
        assert.ok(Math.abs(js.value - wa.value) < 1e-10, `SOUND2CTL parity at ${rate} Hz, block ${b}`);
    }
    wa.destroy();
}

// Control kernels retain note ordering, curves and release semantics.
for (const kind of ['velocity2ctl', 'phase2ctl', 'pitch2ctl', 'multictl', 'adsr', 'envelope']) {
    const js = new KERNELS[kind]();
    const wa = new WASM[kind]();
    const output = [[new Float32Array(128), new Float32Array(128)]];
    const send = m => { js.message(m); wa.message(m); };
    const near = (a, b, label) => {
        if (a === null) assert.equal(b, null, `${kind}: ${label}`);
        else assert.ok(Math.abs(a - b) < 1e-7, `${kind}: ${label}: ${a} vs ${b}`);
    };
    send({ type: 'param', id: 'noteOffAction', value: 2 });
    send({ type: 'param', id: 'value', value: 20 });
    send({ type: 'param', id: 'attack', value: 0.02 });
    send({ type: 'param', id: 'decCurve', value: -50 });
    send({ type: 'param', id: 'length', value: 450 });
    send({ type: 'param', id: 'mode', value: 2 });
    if (kind === 'adsr') send({ type: 'param', id: 'velocity', value: 1 });
    if (kind === 'pitch2ctl') send({ type: 'map', map: Array.from({ length: 128 }, (_, i) => (127 - i) / 127) });
    if (kind === 'envelope') send({ type: 'curve', curve: { points: [{ x: 0, y: 1, r: 0 }, { x: 0.3, y: 0.2, r: 0.4 }, { x: 1, y: 0.7, r: 0 }] } });
    for (let b = 0; b < 400; b++) {
        if (b === 0) send({ type: 'noteOn', id: 'a', pitch: 45.5, velocity: 0.7, phase: 0.25 });
        if (b === 30) send({ type: 'noteOn', id: 'b', pitch: 64, velocity: 0.3, phase: 0.7 });
        if (b === 50) send({ type: 'noteMod', notes: [['b', 66.5, 0.9]] });
        if (b === 70) send({ type: 'noteOff', id: 'a' });
        if (b === 90) send({ type: 'noteOff', id: 'b' });
        if (b === 120) send({ type: 'noteOn', id: 'c', pitch: 55, velocity: 1, phase: 0 });
        if (b === 180) send({ type: 'allOff' });
        if (b === 230) send({ type: 'noteOn', id: 'd', pitch: 60, velocity: 0.5, phase: 0 });
        if (b === 300) { js.panic(); wa.panic(); }
        js.process([[]], output); wa.process([[]], output);
        near(js.value, wa.value, `value at block ${b}`);
        if (kind === 'envelope') near(js.meter, wa.meter, `meter at block ${b}`);
    }
    wa.destroy();
}

// Each converter applies only the graph's Out Smooth, in both DSP backends.
for (const opts of [{}, { kernels: WASM, heap }]) {
    for (const kind of ['velocity2ctl', 'phase2ctl', 'pitch2ctl', 'sound2ctl']) {
        const { dsp, graph, kernel, render } = dspTestHost(opts);
        const source = dsp.create(kind);
        const target = dsp.create('amp');
        target.param('fine', 1);
        source.param('outSmooth', 1000);
        source.routes([{ to: target.h, id: 'fine', min: 0, max: 1 }]);
        if (kind !== 'sound2ctl') source.send({ type: 'noteOn', id: 1, pitch: 21, velocity: 0, phase: 0 });
        render(375);
        const raw = kind === 'sound2ctl' ? 0.5 : 0;
        assert.equal(kernel(source).value, raw, `${kind}: source value is not smoothed`);
        const expected = raw + (1 - raw) * Math.exp(-1);
        assert.ok(Math.abs(graph.nodes.get(target.h).values.fine - expected) < 1e-6, `${kind}: one output smoothing stage`);
        source.param('outSmooth', 0);
        render();
        assert.equal(graph.nodes.get(target.h).values.fine, raw, `${kind}: zero Out Smooth jumps to the target`);
        source.destroy();
        target.destroy();
    }
}

// LFO control, tremolo and panning follow the same deterministic waveforms and MIDI pitch.
for (const [wave, duty] of [[0, 50], [1, 50], [2, 50], [3, 50], [3, 25], [3, 80], [3, 0], [3, 100], [7, 50]]) for (const mode of [0, 1, 2]) {
    const js = new KERNELS.lfo();
    const wa = new WASM.lfo();
    const send = m => { js.message(m); wa.message(m); };
    for (const [id, value] of [['wave', wave], ['mode', mode], ['freq', 4], ['phase', 0.2],
        ['amp', 75], ['outMin', 10], ['outMax', 90], ['outSmooth', 100], ['duty', duty]]) send({ type: 'param', id, value });
    const input = [[new Float32Array(128).fill(0.7), new Float32Array(128).fill(-0.3)]];
    const a = [[new Float32Array(128), new Float32Array(128)]];
    const b = [[new Float32Array(128), new Float32Array(128)]];
    for (let block = 0; block < 24; block++) {
        if (block === 4) send({ type: 'param', id: 'unit', value: 4 });
        if (block === 5) send({ type: 'noteOn', id: 'a', pitch: 60, phase: 0.3 });
        if (block === 8) send({ type: 'noteOn', id: 'b', pitch: 67 });
        if (block === 12) send({ type: 'noteOff', id: 'b' });
        if (block === 16) send({ type: 'param', id: 'enabled', value: 0 });
        if (block === 18) send({ type: 'param', id: 'enabled', value: 1 });
        if (block === 20) { js.songStart(); wa.songStart(); }
        const live = js.process(input, a);
        assert.equal(wa.process(input, b), live, `LFO wave ${wave}, duty ${duty}, mode ${mode}`);
        if (js.value === null) assert.equal(wa.value, null);
        else assert.ok(Math.abs(js.value - wa.value) < 1e-8, `LFO control wave ${wave}, duty ${duty}, mode ${mode}`);
        assert.ok(Math.abs(js.meter - wa.meter) < 1e-6, 'LFO meter');
        if (live) for (let c = 0; c < 2; c++) for (let i = 0; i < 128; i++) {
            assert.ok(Math.abs(a[0][c][i] - b[0][c][i]) < 1e-6, `LFO wave ${wave}, duty ${duty}, mode ${mode}, sample ${i}`);
        }
    }
    wa.destroy();
}

// Compressor modes, sidechain, filtering, lookahead and meter match the JavaScript fallback.
for (const mode of [0, 1, 2]) {
    const js = new KERNELS.compressor();
    const wa = new WASM.compressor();
    for (const k of [js, wa]) {
        for (const [id, value] of [['mode', mode], ['sidechain', 1], ['scHpf', 200], ['threshold', -24],
            ['knee', 8], ['slope', 0.7], ['attack', 5], ['release', 40], ['makeup', 3], ['mix', 75]]) k.param(id, value);
    }
    const a = [[new Float32Array(128), new Float32Array(128)]];
    const b = [[new Float32Array(128), new Float32Array(128)]];
    for (let block = 0; block < 160; block++) {
        const signal = scale => [
            Float32Array.from({ length: 128 }, (_, i) => scale * Math.sin((block * 128 + i) * 0.1)),
            Float32Array.from({ length: 128 }, (_, i) => scale * Math.cos((block * 128 + i) * 0.07)),
        ];
        const inputs = block < 100 ? [signal(0.7), signal(0.4)] : [[], []];
        const live = js.process(inputs, a);
        assert.equal(wa.process(inputs, b), live, `compressor mode ${mode}, block ${block}`);
        if (live) for (let c = 0; c < 2; c++) for (let i = 0; i < 128; i++) {
            assert.ok(Math.abs(a[0][c][i] - b[0][c][i]) < 1e-5, `compressor mode ${mode}, block ${block}, sample ${i}`);
        }
        assert.ok(Math.abs(js.meter - wa.meter) < 1e-5, `compressor meter mode ${mode}, block ${block}`);
    }
    wa.destroy();
}

// Native graph carrier selection and gain-reduction reporting match a JavaScript graph.
{
    const builds = [dspTestHost(), dspTestHost({ kernels: WASM, heap })];
    for (const h of builds) {
        const key = h.dsp.create('osc'), source = h.dsp.create('osc'), comp = h.dsp.create('compressor');
        for (const [node, pitch] of [[key, 48], [source, 60]]) {
            node.param('wave', 1);
            node.send({ type: 'noteOn', id: 1, pitch, velocity: 0.8 });
        }
        key.connect(comp); source.connect(comp); comp.connect(h.dsp.destination);
        comp.param('sidechain', 1);
        comp.param('threshold', -24);
        h.comp = comp;
    }
    for (let i = 0; i < 80; i++) {
        const a = builds[0].render(), b = builds[1].render();
        assert.ok(builds[1].graph.prog, 'sidechain compressor retains native rendering');
        for (let j = 0; j < 128; j++) assert.ok(Math.abs(a.L[j] - b.L[j]) < 1e-5, `compressor graph sample ${j}`);
        assert.ok(Math.abs(builds[0].kernel(builds[0].comp).meter - builds[1].kernel(builds[1].comp).meter) < 1e-5);
    }
}

// External sources participate in the native graph and survive Wasm memory growth.
{
    const h = dspTestHost({ kernels: WASM, heap });
    const mic = h.dsp.create('input');
    mic.connect(h.dsp.destination);
    h.graph.ext = [[new Float32Array(128).fill(0.25), new Float32Array(128).fill(-0.5)]];
    mic.send({ type: 'slot', slot: 0 });
    let out = h.render();
    assert.ok(h.graph.prog, 'microphone retains native rendering');
    assert.equal(out.L[0], 0.25);
    assert.equal(out.R[0], -0.5);
    const clip = h.dsp.create('audioClip');
    const k = h.kernel(clip);
    clip.connect(h.dsp.destination);
    k.left.fill(0.5); k.right.fill(0.25); k.live = true;
    heap.memory.grow(1);
    out = h.render();
    assert.ok(h.graph.prog, 'audio clips retain native rendering');
    assert.equal(out.L[0], 0.75);
    assert.equal(out.R[0], -0.25);
    assert.equal(k.left.buffer, heap.memory.buffer, 'clip views follow memory growth');
    k.live = false;
    mic.destroy(); clip.destroy();
}

// LFO tremolo remains on the native graph path when sound is connected.
{
    const { dsp, graph, render } = dspTestHost({ kernels: WASM, heap });
    const src = dsp.create('osc');
    const lfo = dsp.create('lfo');
    const amp = dsp.create('amp');
    for (const [id, v] of [['mode', 1], ['amp', 0], ['outMin', 50], ['outMax', 50]]) lfo.param(id, v);
    amp.connect(dsp.destination);
    src.send({ type: 'noteOn', id: 1, pitch: 60, velocity: 1 });
    render();
    assert.ok(graph.prog, 'native render while the LFO only modulates');
    src.connect(lfo);
    lfo.connect(amp);
    render();
    assert.ok(graph.prog, 'native render for the tremolo');
    const s = graph.nodes.get(src.h).outs[0][0];
    const t = graph.nodes.get(lfo.h).outs[0][0];
    assert.ok(Math.abs(s[64]) > 1e-3 && Math.abs(t[64] - 0.5 * s[64]) < 1e-6, 'native sound at 50 % volume');
    const a = graph.nodes.get(amp.h).outs[0][0];
    assert.ok(Math.abs(a[64] - t[64]) < 1e-6, 'into the native AMP');
    lfo.param('outSmooth', 100);
    lfo.param('outMin', 100);
    lfo.param('outMax', 100);
    render();
    assert.ok(Math.abs(graph.nodes.get(lfo.h).k.audioValue - (1 - 0.5 * Math.exp(-128 / 4800))) < 1e-9,
        'smoothing advances per sample in the mixed native graph');
    lfo.param('mode', 2);
    lfo.param('outSmooth', 0);
    lfo.param('outMin', 100);
    lfo.param('outMax', 100);
    render();
    const [panL, panR] = graph.nodes.get(lfo.h).outs[0];
    assert.ok(panL.every(v => v === 0), 'panning mutes the opposite channel in mixed rendering');
    assert.ok(Math.abs(panR[64] - graph.nodes.get(src.h).outs[0][1][64]) < 1e-6, 'panning preserves the selected native input channel');
    assert.ok(graph.prog, 'panning also uses native rendering');
    src.disconnect(lfo);
    lfo.disconnect(amp);
    render();
    assert.ok(graph.prog, 'native rendering restored');
    assert.equal(graph.nodes.get(lfo.h).audio, false);
    src.destroy(); lfo.destroy(); amp.destroy();
}

// PANIC through the host: echo tail with feedback into a reverb, in the JS graph and the native graph
for (const opts of [{}, { kernels: WASM, heap }]) {
    const { dsp, graph, render } = dspTestHost(opts);
    const src = dsp.create('osc');
    const echo = dsp.create('echo');
    const verb = dsp.create('reverb');
    src.connect(echo);
    echo.connect(verb);
    verb.connect(dsp.destination);
    echo.send({ type: 'param', id: 'feedback', value: 0.95 });
    echo.send({ type: 'param', id: 'delay', value: 50 });
    src.send({ type: 'noteOn', id: 1, pitch: 60, velocity: 1 });
    render(20);
    src.send({ type: 'allOff' });
    const peak = () => { const { L, R } = render(); return Math.max(...L.map(Math.abs), ...R.map(Math.abs)); };
    let before = 0;
    for (let i = 0; i < 40; i++) before = Math.max(before, peak());
    assert.ok(before > 1e-3, `tail still sounding before the panic (${before})`);
    dsp.panic();
    for (let i = 0; i < 20; i++) assert.equal(peak(), 0, `${opts.kernels ? 'native' : 'JS'} graph silent after the panic`);
    src.send({ type: 'noteOn', id: 2, pitch: 60, velocity: 1 });
    let after = 0;
    for (let i = 0; i < 20; i++) after = Math.max(after, peak());
    assert.ok(after > 1e-3, 'plays again after the panic');
    src.destroy(); echo.destroy(); verb.destroy();
}

// ---- the controller lists match the module definitions ----
const graphOnly = { delay: ['loop'] }; // sent by the graph itself (Graph.tuneLoops), no module control
const outControls = ['outController', 'outMin', 'outMax', 'outSmooth'];
const graphControls = {
    sound2ctl: outControls, input: ['mic'], lfo: ['outController'],
    velocity2ctl: outControls, phase2ctl: outControls, pitch2ctl: outControls, multictl: ['outMin', 'outMax'],
    adsr: outControls, envelope: outControls,
};
for (const [kind, spec] of Object.entries(SPECS)) {
    if (kind === 'bus' || kind === 'audioClip') continue; // no module of its own
    const def = getModule({ dcblock: 'DC BLOCKER' }[kind] ?? kind.toUpperCase());
    assert.ok(def, kind);
    assert.deepEqual(spec.params.filter((id) => !graphOnly[kind]?.includes(id)).sort(), def.params.filter((p) => p.dsp !== false && !graphControls[kind]?.includes(p.id)).map((p) => p.id).sort(), `${kind}: every controller is mapped`);
}

// ---- parity: the same messages and input into both kernels give the same samples ----
const N = 128;
const stereo = () => [new Float32Array(N), new Float32Array(N)];
function noise(seed) {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2 ** 31 - 1;
    };
}

// script: [[block, message], ...]; input: (block, i, ch) -> sample, or null (nothing connected)
function compare(kind, { opts = {}, script = [], input = null, gaps = () => false, blocks = 200, tol = 1e-5, inHeap = false, channels = 2 }) {
    const js = new KERNELS[kind](opts);
    const wa = new WASM[kind](opts);
    let worst = 0;
    let at = -1;
    const output = () => Array.from({ length: channels }, () => new Float32Array(N));
    const outPtrs = inHeap ? Array.from({ length: channels }, () => heap.alloc(N * 4)) : null;
    const outW = outPtrs ? [outPtrs.map((p) => heap.f32(p, N))] : [output()];
    for (let b = 0; b < blocks; b++) {
        for (const [when, m] of script) if (when === b) {
            if (m === 'panic') { js.panic(); wa.panic(); } else { js.message(m); wa.message(m); }
        }
        let ins = [[]];
        if (input && !gaps(b)) {
            const [L, R] = stereo();
            for (let i = 0; i < N; i++) { L[i] = input(b, i, 0); R[i] = input(b, i, 1); }
            ins = [[L, R]];
        }
        const outJ = [output()];
        const rj = js.process(ins, outJ) !== false;
        if (outPtrs && outW[0][0].buffer !== heap.memory.buffer) outW[0] = outPtrs.map((p) => heap.f32(p, N));
        const rw = wa.process(ins, outW) !== false;
        if (outPtrs && outW[0][0].buffer !== heap.memory.buffer) outW[0] = outPtrs.map((p) => heap.f32(p, N));
        if (kind === 'spectra') {
            assert.equal(wa.meter, js.meter, `SPECTRA cycle reports match at block ${b}`);
            assert.equal(wa.dormant, js.dormant, `SPECTRA dormant flags match at block ${b}`);
        }
        assert.equal(rw, rj, `${kind}: same silent flag at block ${b}`);
        if (!rj) continue; // silent outputs are undefined
        for (let c = 0; c < channels; c++) {
            for (let i = 0; i < N; i++) {
                const d = Math.abs(outJ[0][c][i] - outW[0][c][i]);
                assert.ok(Number.isFinite(outW[0][c][i]), `${kind}: finite output`);
                if (d > worst) { worst = d; at = b; }
            }
        }
    }
    wa.destroy();
    js.destroy?.();
    if (outPtrs) outPtrs.forEach((p) => heap.free(p));
    assert.ok(worst <= tol, `${kind} ${JSON.stringify(script.slice(0, 3))}: differs by ${worst} at block ${at}`);
    return worst;
}
const param = (id, value) => ({ type: 'param', id, value });
const noteOn = (id, pitch, velocity = 0.8, phase) => ({ type: 'noteOn', id, pitch, velocity, ...(phase === undefined ? {} : { phase }) });

// SAMPLER: all six playback modes and interpolation choices, non-engine sample rates,
// stereo/mono, moving selections, glides, sample replacement and one-shot end conditions.
const sampleL = Float32Array.from({ length: 9001 }, (_, i) => 0.6 * Math.sin(i * 0.13) + 0.1 * Math.cos(i * 0.031));
const sampleR = Float32Array.from(sampleL, v => -v * 0.4);

// SPECTRA: curved envelopes, phase starts, wraps, glides, voice stealing and successive swaps.
for (const channels of [1, 2]) compare('spectra', {
    channels, inHeap: true, blocks: 180, tol: 1e-6,
    script: [
        [0, noteOn(99, 60)], // No sample yet: note must stay silent.
        [1, { type: 'sample', rate: 22050, data: sampleL }],
        [1, param('polyphony', 2)],
        [1, param('attack', 0.008)], [1, param('decay', 0.027)], [1, param('sustain', 0.4)],
        [1, param('release', 0.03)], [1, param('gain', 0.7)],
        [1, param('atkCurve', -75)], [1, param('decCurve', 100)], [1, param('relCurve', -50)],
        [1, noteOn(1, 60.37, 0.9, 0.999)], [2, noteOn(2, 48.21, 0.4, -0.25)],
        [3, { type: 'noteMod', notes: [[1, 84.9, 0.25], [2, 51.2, 0.8]] }],
        [5, { type: 'sample', rate: 22050, data: sampleR }],
        [6, { type: 'sample', rate: 22050, data: sampleL.slice() }],
        [8, noteOn(3, 72.1, 0.8, 1.25)], [9, noteOn(3, 66.3, 0.5, 0.5)],
        [12, param('atkCurve', 100)], [12, param('decCurve', -100)],
        [14, { type: 'noteOff', id: 2 }], [15, { type: 'noteOff', id: 3 }],
        [28, param('polyphony', 1)], [29, noteOn(4, 72, 0.8)],
        [32, param('gain', 0)], [34, param('gain', 0.45)],
        [40, { type: 'allOff' }], [41, noteOn(5, 60, 0.7)],
        [44, 'panic'], [45, noteOn(6, 60, 0.5)],
        [48, { type: 'noteOff', id: 6 }],
        [80, { type: 'sample', rate: 22050, data: sampleR }],
    ],
});

compare('spectra', {
    inHeap: true, blocks: 520, tol: 1e-6,
    script: [
        [0, { type: 'sample', rate: 22050, data: sampleL }],
        [0, noteOn(1, 60, 1)],
        [1, { type: 'nextSample', rate: 22050, data: sampleR, frame: 5 }],
        [155, { type: 'phaseSample', rate: 22050, data: sampleR, frame: 5 }],
        [165, { type: 'phaseSample', rate: 22050, data: sampleL.slice() }],
        [170, { type: 'sample', rate: 22050, data: sampleR.slice() }],
        [190, { type: 'nextSample', rate: 22050, data: sampleL, frame: 8 }],
        [320, { type: 'nextSample', rate: 22050, data: sampleR, frame: 11 }],
    ],
});

compare('spectra', {
    inHeap: true, blocks: 360, tol: 1e-6,
    script: [
        [0, { type: 'sample', rate: 48000, data: Float32Array.from({ length: 48000 * 16 }, (_, i) => 0.3 * Math.sin(i * 0.17)) }],
        [0, noteOn(1, 60, 1, 0.9)],
        [4, { type: 'sample', rate: 48000, data: sampleL }],
        [5, { type: 'sample', rate: 48000, data: sampleR }],
        [6, noteOn(2, 79.3, 0.6, 0.9)],
        [20, { type: 'sample', rate: 48000, data: new Float32Array(48000 * 16).fill(0.2) }],
        [35, { type: 'sample', rate: 48000, data: sampleL }],
        [36, { type: 'nextSample', rate: 48000, data: sampleR }],
        [44, { type: 'noteMod', notes: [[1, 87.6, 0.8], [2, 43.2, 0.3]] }],
        [80, param('sampleLength', 1)],
        [85, { type: 'phaseSample', rate: 48000, data: new Float32Array(48000 * 2).fill(-0.2) }],
    ],
});

// Equal loops are shared, but old PCM must remain valid during a native-rendered sample swap.
{
    const counts = { banks: 0, releases: 0 };
    let failBank = false;
    const native = wasmKernels({
        ...x,
        ms_sample_create(...args) { if (failBank) return 0; counts.banks++; return x.ms_sample_create(...args); },
        ms_sample_free(ptr) { counts.releases++; x.ms_sample_free(ptr); },
    }, 48000);
    const a = new native.kernels.spectra(), b = new native.kernels.spectra();
    for (const k of [a, b]) k.message({ type: 'sample', rate: 48000, data: sampleL.slice() });
    assert.equal(counts.banks, 1, 'SPECTRA clones share equal loop PCM');
    a.message(noteOn(1, 60));
    a.message({ type: 'sample', rate: 48000, data: sampleR });
    b.destroy();
    assert.ok(a.process([[]], [stereo()]), 'old sample remains valid after its cache owner is destroyed');
    const previous = a.sampleEntry;
    failBank = true;
    assert.throws(() => a.message({ type: 'sample', rate: 48000, data: sampleL }), /cannot allocate sample/);
    assert.equal(a.sampleEntry, previous, 'failed replacement preserves the sounding loop');
    assert.throws(() => a.message({ type: 'sample', rate: 0, data: sampleL }), /invalid sample/);
    failBank = false;
    a.message({ type: 'nextSample', rate: 48000, data: sampleL });
    const staged = a.nextEntry;
    for (let i = 0; i < 72; i++) a.process([[]], [stereo()]);
    assert.equal(a.meter, 1, 'native kernel reports consuming its staged frame');
    assert.equal(a.sampleEntry, staged, 'staged cache ownership becomes current after native consumption');
    assert.equal(a.nextEntry, null);
    assert.ok(a.process([[]], [stereo()]), 'native old PCM remains valid during the cycle fade');
    a.destroy(); a.destroy();
    assert.equal(counts.banks, counts.releases, 'sample cache ownership is fully released');
}

for (const playMode of [0, 1, 2, 3, 4, 5]) for (const interpolation of [0, 1, 2]) {
    for (const channels of [1, 2]) compare('sampler', {
        channels, blocks: 160, inHeap: true, tol: 1e-5,
        script: [
            [0, { type: 'sample', rate: 22050, channels: [sampleL, sampleR] }],
            [0, param('playMode', playMode)], [0, param('interpolation', interpolation)],
            [0, param('attack', 0.001)], [0, param('release', 0.012)],
            [0, param('selStart', 12.31)], [0, param('selLength', 60.23)],
            [0, noteOn(1, 60.37, 0.9, 0.75)], [3, noteOn(2, 48.21, 0.4)],
            [4, noteOn(8, 60, 0.8, 0.25)], [5, noteOn(9, 60, 0.8, 0.5)],
            [6, noteOn(8, 60, 0.8, -0.25)], [7, noteOn(9, 60, 0.8, 1.25)],
            [8, { type: 'noteMod', notes: [[1, 84.9, 0.25], [2, 51.2, 0.8]] }],
            [12, param('transpose', -5)], [13, param('finetune', 23)],
            [20, param('selStart', 87.3)], [21, param('selLength', 0)],
            [24, noteOn(3, 127.4)], [28, param('selLength', 12)],
            [32, { type: 'noteOff', id: 2 }], [34, param('release', 1)],
            [40, { type: 'sample', rate: 96000, channels: [sampleR] }],
            [41, noteOn(4, 60.8)], [44, param('playMode', 4)], [50, param('playMode', 2)],
            [55, param('selStart', 0)], [55, param('selLength', 100)],
            [70, 'panic'], [72, noteOn(5, 58.2)], [80, { type: 'allOff' }],
            [90, { type: 'sample', rate: 0, channels: null }], [91, noteOn(6, 60)],
            [100, { type: 'sample', rate: 48000, channels: [sampleL] }], [101, noteOn(7, 64.5)],
        ],
    });
}

// Sample synth curves, including live edits, interrupted stages and retriggers.
for (const kind of ['sampler', 'wavetable']) for (const amount of [-100, 0, 100]) {
    compare(kind, {
        blocks: 100,
        script: [
            ...(kind === 'sampler' ? [[0, { type: 'sample', rate: 48000, channels: [sampleL, sampleR] }], [0, param('playMode', 3)]] : []),
            [0, param('attack', 0.02)], [0, param('decay', 0.03)], [0, param('sustain', 0.35)],
            [0, param('release', 0.04)], [0, param('atkCurve', amount)],
            [0, param('decCurve', amount)], [0, param('relCurve', amount)], [0, noteOn(1, 60.3, 0.9, 0.2)],
            [10, { type: 'noteOff', id: 1 }], [12, param('relCurve', -amount)], [14, param('release', 0.015)],
            [24, noteOn(2, 72.1)], [26, param('atkCurve', -amount)], [27, param('attack', 0.04)],
            [29, { type: 'noteOff', id: 2 }], [31, { type: 'noteOff', id: 2 }],
            [32, noteOn(2, 67.4)], [50, param('decCurve', -amount)], [51, param('decay', 0.01)],
            [60, { type: 'noteOff', id: 2 }], [61, noteOn(2, 48.2)], [80, 'panic'],
        ],
    });
}

for (const kind of ['sampler', 'wavetable', 'spectra']) {
    compare(kind, {
        blocks: 160,
        script: [
            ...(kind === 'sampler' ? [[0, { type: 'sample', rate: 48000, channels: [sampleL, sampleR] }], [0, param('playMode', 3)]] : []),
            [0, param('polyphony', 32)],
            ...Array.from({ length: 36 }, (_, i) => [i, noteOn(i + 1, 40 + i * 0.7, 0.6)]),
            [38, noteOn(35, 70.33, 0.9)], // retrigger by id rather than stealing another voice
            [40, param('polyphony', 3)], [41, param('polyphony', 8)],
            [42, { type: 'noteMod', notes: [[35, 60.7, 0.2], [36, 61.3, 0.9]] }],
            [45, param('attack', 0.03)], [46, param('decay', 0.01)], [47, param('sustain', 0.2)],
            [48, param('gain', 0.7)], [50, noteOn(40, 67, 1)],
            [60, param('release', 0.02)], [62, { type: 'noteOff', id: 40 }],
            [70, { type: 'allOff' }], [72, noteOn(41, 65)], [80, 'panic'], [82, noteOn(42, 44.1)],
        ],
    });
}

// WAVETABLE: exact FFT mipmaps for power-of-two and resampled odd-sized frames,
// phase wrapping, high-note anti-aliasing, frame morphing, layout changes and builtin fallback.
for (const frame of [2, 7, 256, 257, 2048, 4096]) for (const interpolation of [0, 1, 2]) {
    const data = Float32Array.from({ length: frame * 3 + 1 }, (_, i) => Math.sin(i * 0.17) * 0.5 + Math.cos(i * 0.043) * 0.3);
    compare('wavetable', {
        blocks: 140, inHeap: true, channels: interpolation === 0 ? 1 : 2,
        script: [
            [0, { type: 'table', data, frame }], [0, param('interpolation', interpolation)],
            [0, param('attack', 0.001)], [0, param('release', 0.01)],
            [0, noteOn(1, 48.7, 0.9, -0.3)], [1, noteOn(2, 110.3, 0.6, 1.25)],
            [3, param('position', 100)], [12, param('position', 27.3)],
            [20, { type: 'noteMod', notes: [[1, 94.2, 0.2]] }],
            [30, param('block', 1)], [35, param('position', 50.5)],
            [40, param('block', 5)], [50, param('block', 0)],
            [60, { type: 'noteOff', id: 2 }], [65, { type: 'table', data: null }],
            [68, noteOn(3, 69.25, 0.7, 0.25)], [70, param('position', 81.7)],
            [90, 'panic'], [92, noteOn(4, 127, 0.6)], [100, { type: 'allOff' }],
        ],
    });
}

// Uploads and mipmaps are shared across cloned Patch messages, released at their last owner,
// and never grow memory during rendering (including first-time FFT/frame visits).
{
    const counts = { banks: 0, bankFrees: 0, tables: 0, tableFrees: 0 };
    let failBank = false, failTable = false;
    const api = {
        ...x,
        ms_sample_create(...args) { if (failBank) return 0; counts.banks++; return x.ms_sample_create(...args); },
        ms_sample_free(ptr) { counts.bankFrees++; x.ms_sample_free(ptr); },
        ms_table_create(...args) { if (failTable) return 0; counts.tables++; return x.ms_table_create(...args); },
        ms_table_free(ptr) { counts.tableFrees++; x.ms_table_free(ptr); },
    };
    const native = wasmKernels(api, 48000);
    const a = new native.kernels.sampler(), b = new native.kernels.sampler();
    for (const k of [a, b]) k.message({ type: 'sample', rate: 48000, channels: [sampleL.slice(), sampleR.slice()] });
    assert.equal(counts.banks, 1, 'stereo PCM shared by content');
    a.destroy();
    assert.equal(counts.bankFrees, 0, 'another sampler still owns the data');
    b.message(noteOn(1, 60));
    assert.equal(b.process([[]], [stereo()]), true, 'surviving owner still plays');
    b.destroy(); b.destroy();
    assert.equal(counts.bankFrees, 1, 'last owner frees PCM once');
    const c = new native.kernels.wavetable(), d = new native.kernels.wavetable();
    assert.equal(c.sampleEntry, d.sampleEntry, 'builtin PCM shared');
    assert.equal(c.tableEntry, d.tableEntry, 'builtin FFT cache shared');
    const custom = sampleL.slice(0, 1024);
    for (const k of [c, d]) k.message({ type: 'table', data: custom.slice(), frame: 256 });
    assert.equal(c.tableEntry, d.tableEntry, 'cloned custom tables share mipmaps');
    c.param('block', 2);
    assert.notEqual(c.tableEntry, d.tableEntry, 'different frame sizes have different caches');
    const previous = c.tableEntry;
    failTable = true;
    assert.throws(() => c.param('block', 3), /cannot allocate wavetable/);
    assert.equal(c.tableEntry, previous, 'failed layout change preserves the current table');
    assert.throws(() => c.message({ type: 'table', data: sampleR, frame: 7 }), /cannot allocate wavetable/);
    assert.equal(c.tableEntry, previous, 'failed replacement preserves the current table and releases its new PCM');
    failTable = false;
    failBank = true;
    assert.throws(() => c.message({ type: 'table', data: sampleR, frame: 7 }), /cannot allocate sample/);
    assert.equal(c.tableEntry, previous);
    failBank = false;
    c.destroy();
    d.message(noteOn(1, 60));
    const mem = native.heap.memory.buffer;
    const outputs = [stereo()];
    for (let i = 0; i < 80; i++) {
        d.param('position', i % 2 ? 100 : 0);
        assert.equal(d.process([[]], outputs), true);
        assert.equal(native.heap.memory.buffer, mem, 'first-time frame builds cannot detach graph buffers');
    }
    d.destroy();
    assert.equal(counts.banks, counts.bankFrees, 'all native PCM freed');
    assert.equal(counts.tables, counts.tableFrees, 'all native mipmaps freed');
}

// Modules use the native graph through real state uploads, including a Patch container.
for (const type of ['SAMPLER', 'WAVETABLE', 'SPECTRA']) {
    const h = dspTestHost({ kernels: WASM, heap });
    const engine = { ctx: { get currentTime() { return h.time; } }, dsp: h.dsp };
    const root = await PatchRuntime.create(engine, h.dsp.destination);
    const folder = await root.addModule('PATCH');
    const state = type === 'SPECTRA' ? {
        levels: Array.from({ length: 128 }, (_, i) => i === 0 ? 20 : i === 127 ? 60 : 0),
        detunes: Array.from({ length: 128 }, (_, i) => i === 127 ? -35 : 0),
    } : { sampleId: addSample({ rate: 48000, channels: [sampleL] }), frame: 256 };
    const entry = await folder.inst.patch.addModule(type, { state, values: type === 'SPECTRA' ? {} : { playMode: 3 } });
    assert.ok(folder.inst.patch.connect(entry.id, 0) && root.connect(folder.id, 0));
    folder.inst.noteOn(1, 60.7, 0.8, 0.3);
    let peak = 0;
    for (let i = 0; i < 20; i++) peak = Math.max(peak, ...h.render().L.map(Math.abs));
    assert.ok(h.graph.prog, `${type} can run entirely through the native graph`);
    assert.ok(peak > 0.01);
    h.dsp.panic();
    assert.ok(h.render().L.every(v => v === 0), `${type}: native graph panic is silent`);
    root.destroy();
    h.dsp.destination.destroy();
}

// Native graph reports replenish phase frames without calling the adapter's process().
{
    const h = dspTestHost({ kernels: WASM, heap });
    const src = h.dsp.create('spectra');
    src.connect(h.dsp.destination);
    const frames = [
        new Float32Array(9001).fill(0.2),
        new Float32Array(9001).fill(-0.2),
    ];
    const cycles = [];
    src.onMeter = (cycle) => {
        if (!cycle) return;
        cycles.push(cycle);
        src.send({ type: 'nextSample', rate: 48000, data: frames[(cycle + 1) % 2] });
    };
    src.send({ type: 'sample', rate: 48000, data: frames[0] });
    src.send({ type: 'nextSample', rate: 48000, data: frames[1] });
    src.send(noteOn(1, 60, 1));
    h.render(320);
    assert.ok(h.graph.prog, 'phase cycling runs through the single-call native graph');
    assert.deepEqual(cycles, [1, 2, 3, 4], 'native graph meter delivery prepares successive frames');
    src.destroy();
    h.dsp.destination.destroy();
}

// Nested SPECTRA copies generate once and share native current/staged PCM across 16 instances.
{
    const previousWorker = globalThis.Worker;
    const workers = [];
    globalThis.Worker = class {
        constructor() { workers.push(this); this.requests = []; this.terminated = false; }
        postMessage(message) { this.requests.push(message); }
        terminate() { this.terminated = true; }
    };
    const counts = { banks: 0, releases: 0, reads: 0 };
    const native = wasmKernels({
        ...x,
        ms_sample_create(...args) { counts.banks++; return x.ms_sample_create(...args); },
        ms_sample_free(ptr) { counts.releases++; x.ms_sample_free(ptr); },
        ms_sample_data(ptr) { counts.reads++; return x.ms_sample_data(ptr); },
    }, 48000);
    const h = dspTestHost(native);
    let root;
    try {
        root = await PatchRuntime.create({ ctx: { sampleRate: 48000 }, dsp: h.dsp }, h.dsp.destination);
        const folder = await root.addModule('PATCH');
        const midi = await folder.inst.patch.addModule('MULTIMIDI');
        const nested = await folder.inst.patch.addModule('PATCH');
        const entry = await nested.inst.patch.addModule('SPECTRA', { values: { sampleLength: SPECTRA_SAMPLE_SECONDS } });
        nested.inst.patch.connect(entry.id, 0);
        folder.inst.patch.connect(midi.id, nested.id);
        folder.inst.patch.connect(nested.id, 0);
        root.connect(folder.id, 0);
        root.setParam(folder.id, 'instances', 16);
        await folder.inst.sync();
        const copies = () => [folder.inst.patch, ...folder.inst.clones]
            .map(rt => rt.modules.get(nested.id).inst.patch.modules.get(entry.id));
        assert.equal(copies().length, 16);
        assert.equal(workers.length, 1, 'nested copies share one generation worker');
        assert.equal(workers[0].requests.length, 1);
        assert.equal(workers[0].requests[0].seconds, SPECTRA_SAMPLE_SECONDS, 'saved length reaches shared generation');
        assert.equal(nested.inst.patch.toJSON().modules.find(m => m.id === entry.id).values.sampleLength, SPECTRA_SAMPLE_SECONDS, 'sample length is serialized as a controller');
        assert.equal(counts.banks, 1, '16 native kernels allocate only one initial PCM bank');
        assert.equal(new Set(copies().map(e => h.kernel(e.inst.node).sampleEntry)).size, 1);
        const request = workers[0].requests[0];
        const data = new Float32Array(96000 * SPECTRA_SAMPLE_SECONDS).fill(0.1);
        const readsBeforeStage = counts.reads;
        const originalImul = Math.imul;
        let hashes = 0;
        Math.imul = (...args) => { hashes++; return originalImul(...args); };
        try {
            workers[0].onmessage({ data: { revision: request.revision, mode: request.mode, sample: data } });
        } finally { Math.imul = originalImul; }
        assert.equal(hashes, 0, 'immutable frames do not hash PCM samples per PATCH copy');
        assert.equal(counts.reads - readsBeforeStage, 1, 'one PCM upload, no per-copy content comparisons');
        assert.equal(counts.banks, 2, 'all copies share one upcoming PCM bank');
        assert.equal(new Set(copies().map(e => h.kernel(e.inst.node).nextEntry)).size, 1);
        const voices = copies();
        voices[5].inst.node.send(noteOn(1, 60, 1, 0.9999));
        voices[7].inst.node.send(noteOn(2, 72, 0.5, 0.3));
        voices[0].inst.node.send(noteOn(3, 48, 0.5, 0.2));
        voices[3].inst.node.send(noteOn(4, 55, 0.5, 0.4));
        voices[11].inst.node.send(noteOn(5, 64, 0.5, 0.6));
        const readsBeforeFade = counts.reads;
        h.render(2);
        assert.ok(h.graph.prog, 'shared phase refresh uses the native graph');
        assert.equal(workers[0].requests.length, 2, 'one loop boundary requests one shared successor');
        assert.equal(new Set(copies().map(e => h.kernel(e.inst.node).sampleEntry)).size, 1, 'all copies adopt the same phase frame');
        assert.equal(counts.banks, 2, 'phase refresh does not allocate per-instance PCM');
        assert.equal(counts.reads, readsBeforeFade, 'five held notes adopt prepared phases without rescanning PCM');
        const separate = await nested.inst.patch.addModule('SPECTRA');
        await folder.inst.sync();
        assert.equal(workers.length, 2, 'different logical SPECTRA modules retain independent generators');
        assert.notEqual(h.kernel(separate.inst.node).sampleEntry, h.kernel(entry.inst.node).sampleEntry);
        root.setParam(folder.id, 'instances', 1);
        await folder.inst.sync();
        assert.ok(workers.every(worker => !worker.terminated), 'removing clones does not stop their original generators');
    } finally {
        root?.destroy();
        h.dsp.destination.destroy();
        if (previousWorker === undefined) delete globalThis.Worker;
        else globalThis.Worker = previousWorker;
    }
    assert.ok(workers.every(worker => worker.terminated), 'destroying the PATCH releases shared workers');
    assert.equal(counts.banks, counts.releases, 'all shared PCM cache ownership is released');
}

// Sample-based graphs switch safely between the single-call native runner and mixed rendering.
for (const kind of ['sampler', 'wavetable']) {
    const h = dspTestHost({ kernels: { ...WASM, jsonly: KERNELS.bus }, heap });
    const src = h.dsp.create(kind);
    src.connect(h.dsp.destination);
    if (kind === 'sampler') {
        src.send({ type: 'sample', rate: 48000, channels: [sampleL] });
        src.param('playMode', 3);
    }
    if (kind === 'spectra') src.send({ type: 'sample', rate: 48000, data: sampleL });
    src.send(noteOn(1, 60.7));
    assert.ok(h.render(4).L.some(v => v !== 0));
    assert.ok(h.graph.prog);
    const bus = h.dsp.create('jsonly');
    src.disconnect(h.dsp.destination);
    src.connect(bus); bus.connect(h.dsp.destination);
    assert.ok(h.render(4).L.some(v => v !== 0));
    assert.equal(h.graph.prog, 0);
    bus.destroy();
    src.connect(h.dsp.destination);
    assert.ok(h.render(4).L.some(v => v !== 0));
    assert.ok(h.graph.prog);
    src.destroy(); h.dsp.destination.destroy();
}

// SPECTRA old loops are freed inside the single-call native runner, without adapter process calls.
{
    const h = dspTestHost({ kernels: WASM, heap });
    const src = h.dsp.create('spectra');
    const data = new Float32Array(48000 * 15);
    data.fill(0.2);
    src.connect(h.dsp.destination);
    src.send({ type: 'sample', rate: 48000, data });
    src.send(noteOn(1, 60));
    let stableSize;
    for (let i = 0; i < 12; i++) {
        data[0] = 0.2 + i * 0.001;
        src.send({ type: 'sample', rate: 48000, data });
        assert.ok(h.render(10).L.some(v => v !== 0));
        assert.ok(h.graph.prog, 'SPECTRA uses the single-call native graph');
        if (i === 4) stableSize = heap.memory.buffer.byteLength;
        if (i > 4) assert.equal(heap.memory.buffer.byteLength, stableSize, 'completed crossfades recycle PCM memory');
    }
    src.destroy(); h.dsp.destination.destroy();
}

// Block Size modulation can allocate a new layout before or after audio processing. Force
// memory growth to exercise buffer remapping, including the scope and final output copy.
for (const modKind of ['multictl', 'sound2ctl']) {
    const native = wasmKernels({
        ...x,
        ms_table_create(...args) { x.memory.grow(1); return x.ms_table_create(...args); },
    }, 48000);
    const h = dspTestHost(native);
    const src = h.dsp.create('wavetable'), mod = h.dsp.create(modKind);
    src.connect(h.dsp.destination);
    if (modKind === 'sound2ctl') src.connect(mod);
    h.dsp.scope([src.h]);
    src.send(noteOn(1, 60));
    assert.ok(h.render(4).L.some(v => v !== 0));
    const before = x.memory.buffer;
    mod.routes([{ to: src.h, id: 'block', min: 2, max: 2, step: 1 }]);
    const out = h.render();
    assert.notEqual(x.memory.buffer, before, 'Block Size modulation forced a heap growth');
    assert.ok(out.L.every(Number.isFinite) && out.L.some(v => v !== 0));
    assert.equal(h.graph.nodes.get(src.h).outs[0][0].buffer, x.memory.buffer);
    src.destroy(); mod.destroy(); h.dsp.destination.destroy();
}

// Render-time allocations must refresh views before publishing worker audio or reading it
// in the next graph step, in both the native runner and per-kernel render paths.
for (const native of [true, false]) {
    const exports = instantiateDsp(bytes);
    let grow = false;
    const afterRender = (fn, args) => {
        const result = fn(...args);
        if (grow) { grow = false; exports.memory.grow(1); }
        return result;
    };
    const opts = wasmKernels({
        ...exports,
        ms_run: (...args) => afterRender(exports.ms_run, args),
        ms_process: (...args) => afterRender(exports.ms_process, args),
    }, 48000);
    const h = dspTestHost({ ...opts, native });
    const source = h.dsp.create('osc');
    source.connect(h.dsp.destination);
    const published = [new Float32Array(128), new Float32Array(128)];
    h.graph.setTaps(source.h, [{
        slot: 0,
        io: { publish(_slot, channels, silent) {
            assert.equal(silent, false);
            published[0].set(channels[0]);
            published[1].set(channels[1]);
        } },
    }]);
    source.send(noteOn(1, 60));
    h.render();
    grow = true;
    const previous = exports.memory.buffer;
    const output = h.render();
    assert.notEqual(exports.memory.buffer, previous, 'render grew the heap');
    assert.ok(output.L.some(v => v !== 0), 'render still produces audio after growth');
    assert.deepEqual(published[0], output.L, 'worker export uses current audio buffers');
    assert.deepEqual(published[1], output.R);
    source.destroy();
    h.dsp.destination.destroy();
}

// OPERATOR: stereo PM and through-zero FM, monophonic ownership, curves, smoothing and panic.
for (const feedback of [0, 2]) {
    compare('operator', {
        blocks: 160, tol: 1e-5, inHeap: true,
        input: (b, i, ch) => 0.2 * Math.sin((b * N + i) * (ch ? 0.07 : 0.11)),
        gaps: (b) => b >= 50 && b < 60,
        script: [
            [0, param('feedback', feedback)], [0, param('modulation', 25)], [0, param('attack', 0.01)],
            [0, noteOn(1, 60.37, 0.7, 0.2)], [5, param('modulation', 200)], [5, param('frequencyModulation', 8000)],
            [10, { type: 'noteMod', notes: [[1, 72.15, 0.3]] }], [15, param('velocity', 0)],
            [20, param('atkCurve', -100)], [25, param('gain', 0.2)],
            [30, noteOn(2, 65.5)], [35, { type: 'noteOff', id: 1 }],
            [40, param('sustain', 0.3)], [45, param('relCurve', -50)], [60, param('frequencyModulation', 0)], [65, param('release', 0.03)],
            [70, { type: 'noteOff', id: 2 }], [100, 'panic'], [110, noteOn(3, 69, 1, -0.3)],
            [120, { type: 'allOff' }], [130, noteOn(4, 48, 0.5, 1.25)],
        ],
    });
}

function operatorGraph(opts, modulation) {
    const { dsp, graph, render } = dspTestHost(opts);
    const a = dsp.create('operator'), b = dsp.create('operator');
    a.connect(b); b.connect(dsp.destination);
    b.send(param('modulation', modulation));
    render();
    a.send(noteOn(1, 60.37, 1));
    assert.ok(render(4).L.every((v) => v === 0), 'modulator audio alone cannot play a carrier');
    b.send(noteOn(2, 69.12, 1));
    const samples = [];
    for (let i = 0; i < 30; i++) samples.push(...render().L);
    if (opts.heap) assert.ok(graph.prog, 'operator network uses native rendering');
    dsp.panic();
    assert.ok(render().L.every((v) => v === 0), 'operator network panic clears tails');
    a.destroy(); b.destroy();
    return samples;
}
const opJs = operatorGraph({}, 100);
const opNative = operatorGraph({ kernels: WASM, heap }, 100);
const opDry = operatorGraph({ kernels: WASM, heap }, 0);
assert.ok(opNative.every((v, i) => Math.abs(v - opJs[i]) < 1e-5), 'native operator network matches JS');
assert.ok(opNative.some((v, i) => Math.abs(v - opDry[i]) > 0.01), 'operator audio cable modulates downstream phase');

// Strong self-feedback can be chaotic (tiny floating-point differences diverge), so test
// boundedness and deterministic resets in each engine rather than sample equality between them.
for (const K of [KERNELS.operator, WASM.operator]) {
    const k = new K();
    k.message(param('feedback', 100));
    const out = [stereo()];
    k.process([[]], out);
    const play = () => {
        k.message(noteOn(1, 60.13, 1, 0.2));
        const samples = [];
        for (let b = 0; b < 60; b++) {
            k.process([[]], out);
            assert.ok(out[0][0].every((v) => Number.isFinite(v) && Math.abs(v) < 1));
            samples.push(...out[0][0]);
        }
        return samples;
    };
    const first = play();
    k.panic();
    assert.equal(k.process([[]], out), false, 'silent after panic (silent output buffers are undefined)');
    assert.deepEqual(play(), first, 'panic clears self-feedback and filter state');
    k.destroy?.();
}

// IMAGESAMPLER: all scanners, odd and power-of-two table sizes, movement, colours, voice
// stealing, curved envelopes, image replacement/removal, fractional pitch, start phase and panic.
function imageMessage(width, height, seed = 123) {
    const random = noise(seed);
    return { type: 'image', width, height, rgb: Uint8Array.from({ length: width * height * 3 }, () => Math.floor((random() + 1) * 127.5)) };
}
for (const [width, height] of [[1, 1], [3, 5], [256, 256]]) {
    for (const scanType of [0, 1, 2, 3, 4]) {
        for (const resolution of [2, 3, 64, 1024, 2048]) {
            compare('imagesampler', {
                blocks: 100, tol: 2e-6, inHeap: true,
                script: [
                    [0, param('scanType', scanType)], [0, param('resolution', resolution)], [0, param('polyphony', 3)],
                    [0, imageMessage(width, height)], [0, noteOn(1, 48.37, 0.8, 0.23)],
                    [2, noteOn(2, 72.12, 0.5, -0.3)], [4, noteOn(3, 93)], [5, noteOn(4, 60)],
                    [6, param('x', 21)], [7, param('y', 80)], [8, param('length', 20)], [8, param('waveInterpolation', 1)],
                    [9, param('rotation', 179)], [10, param('speed', -3.1)],
                    [11, param('ovalWidth', 30)], [12, param('ovalHeight', 90)], [13, param('ovalRotation', -175)],
                    [13, param('triX1', 3)], [13, param('triY3', 97.5)], [14, param('triX2', 60)],
                    [14, param('redLeft', -80)], [15, param('blueRight', 30)], [16, param('greenRight', -50)],
                    [17, { type: 'noteMod', notes: [[4, 70.34, 0.3]] }],
                    [18, param('atkCurve', -75)], [19, param('decCurve', 100)], [20, param('sustain', 0.2)],
                    [22, param('relCurve', -100)], [23, param('release', 0.01)], [24, { type: 'noteOff', id: 4 }],
                    [30, param('scanType', (scanType + 1) % 5)], [35, param('resolution', 7)], [36, param('waveInterpolation', 0)],
                    [40, imageMessage(7, 3, 321)], [45, param('polyphony', 1)], [50, 'panic'],
                    [55, noteOn(5, 65.5)], [60, { type: 'allOff' }], [65, noteOn(6, 48)],
                    [70, { type: 'image', width: 0, height: 0, rgb: null }],
                    [75, imageMessage(width, height)], [76, noteOn(7, 60)],
                    [80, param('gain', 0.8)], [82, param('release', 0.001)], [83, { type: 'noteOff', id: 7 }],
                ],
            });
        }
    }
}

// Full-size wallpaper and the dimension boundary reach both DSP implementations unchanged.
for (const [width, height] of [[1920, 1080], [8192, 1], [1, 8192]]) {
    compare('imagesampler', {
        blocks: 12, tol: 2e-6, inHeap: true,
        script: [
            [0, imageMessage(width, height)], [0, param('resolution', 1024)], [0, noteOn(1, 60)],
            [3, param('x', 30)], [4, param('rotation', 90)], [6, param('scanType', 2)],
        ],
    });
}

// IMAGESAMPLER Propellor: every voice turned by its note's phase (own tables), voice reuse, phase 0
// sharing the table, switching scanner types mid-note.
for (const speed of [0, 2.7]) {
    compare('imagesampler', {
        blocks: 60, tol: 2e-6, inHeap: true,
        script: [
            [0, param('scanType', 1)], [0, param('speed', speed)], [0, param('polyphony', 3)], [0, param('resolution', 48)],
            [0, imageMessage(40, 30)], [0, noteOn(1, 50, 0.7, 0.13)], [0, noteOn(2, 57.3, 0.6, 0.71)],
            [3, noteOn(3, 62, 0.5, 0)], [6, param('length', 60)], [8, noteOn(4, 66, 0.5, 0.42)],
            [12, param('scanType', 0)], [16, param('scanType', 1)], [20, { type: 'noteOff', id: 2 }],
            [24, noteOn(5, 45, 0.9, 0.9)], [30, param('x', 30)], [36, 'panic'], [38, noteOn(6, 60, 0.8, 0.5)],
        ],
    });
}

// Content-sharing survives cloned messages and releases only the replaced/deleted owner's ref.
for (const K of [KERNELS.imagesampler, WASM.imagesampler]) {
    const a = new K(), b = new K();
    a.message(imageMessage(16, 7));
    b.message(imageMessage(16, 7));
    assert.equal(a.imageEntry, b.imageEntry, 'identical image content prepared once');
    const original = b.imageEntry;
    assert.equal(original.refs, 2);
    a.message(imageMessage(16, 7, 456));
    assert.notEqual(a.imageEntry, b.imageEntry, 'changed content uses its own pyramid');
    assert.equal(original.refs, 1);
    a.destroy();
    assert.equal(original.refs, 1);
    b.message(noteOn(1, 60));
    assert.equal(b.process([[]], [stereo()]), true, 'remaining image owner keeps playing');
    b.message({ type: 'image', width: 0, height: 0, rgb: null });
    assert.equal(original.refs, 0);
    b.destroy();
}

// Fully native sixteen-instance rendering, shared image lifecycle and fractional MIDI notes.
{
    const { dsp, graph, render } = dspTestHost({ kernels: WASM, heap });
    const nodes = [];
    for (let i = 0; i < 16; i++) {
        const node = dsp.create('imagesampler');
        node.send(imageMessage(256, 256));
        node.param('scanType', 1);
        node.connect(dsp.destination);
        node.send(noteOn(i, 48 + i * 0.37));
        nodes.push(node);
    }
    assert.ok(render(20).L.some((v) => Math.abs(v) > 1e-5), 'sixteen moving image scanners produce sound');
    assert.ok(graph.prog, 'image samplers no longer force mixed JS/native rendering');
    nodes[0].destroy();
    assert.ok(render().L.every(Number.isFinite), 'deleting one shared image user preserves the others');
    dsp.panic();
    assert.ok(render().L.every((v) => v === 0), 'native image network panic');
    for (const node of nodes.slice(1)) node.destroy();
}

// Real Patch Instances use sampleFeeder state (not hand-sent image messages).
for (const options of [{}, { kernels: WASM, heap }]) {
    const { dsp, graph, render, kernel } = dspTestHost(options);
    const engine = { ctx: { currentTime: 0 }, dsp, createPatch(sink) { return PatchRuntime.create(this, sink); } };
    const rt = await PatchRuntime.create(engine, dsp.destination);
    const patch = await rt.addModule('PATCH');
    const msg = imageMessage(32, 17);
    const imageId = addImage({ width: msg.width, height: msg.height, rgb: msg.rgb });
    const entry = await patch.inst.patch.addModule('IMAGESAMPLER', {
        state: { imageId }, values: { scanType: 1, resolution: 1024 },
    });
    patch.inst.patch.connect(entry.id, 0);
    rt.connect(patch.id, 0);
    rt.setParam(patch.id, 'instances', 16);
    await patch.inst.sync();
    const copies = [patch.inst.patch, ...patch.inst.clones];
    assert.equal(copies.length, 16);
    const shared = kernel(entry.inst.node).imageEntry;
    assert.ok(copies.every((copy) => kernel(copy.modules.get(entry.id).inst.node).imageEntry === shared));
    assert.equal(shared.refs, 16, 'all sixteen real Patch instances share image preparation');
    for (let i = 0; i < 16; i++) patch.inst.noteOn(100 + i, 48 + i * 0.37, 0.8);
    assert.ok(render(20).L.some((v) => Math.abs(v) > 1e-5), 'all Patch copies play');
    if (options.heap) assert.ok(graph.prog, 'Patch instances use the fully native render path');
    rt.setParam(patch.id, 'instances', 2);
    await patch.inst.sync();
    assert.equal(shared.refs, 2, 'removed instances release their image ownership');
    rt.destroy();
    assert.equal(shared.refs, 0, 'deleting the Patch releases the final prepared image');
}

// DELAY / ECHO: fractional taps, controller glides, tempo sync and all feedback filters.
compare('delay', {
    blocks: 160, input: (b, i, ch) => b < 20 ? Math.sin((b * N + i) * (ch ? 0.13 : 0.1)) : 0,
    script: [[0, param('left', 3.25)], [0, param('right', 5.125)], [10, param('left', 10.7)],
        [15, param('right', 0)], [25, param('unit', 3)], [25, param('left', 0)],
        [35, { type: 'bpm', value: 240 }], [60, param('unit', 0)]],
});
compare('delay', { blocks: 10 });
// Note unit with the graph's loop correction: a note jumps, later `loop` changes glide
compare('delay', {
    blocks: 60, input: (b, i, ch) => Math.sin((b * N + i) * (ch ? 0.13 : 0.1)),
    script: [[0, param('unit', 4)], [0, param('loop', 3.7)], [0, { type: 'noteOn', id: 1, pitch: 69, velocity: 1, phase: 0 }],
        [10, param('loop', 2.25)], [20, { type: 'noteOn', id: 2, pitch: 81, velocity: 1, phase: 0 }], [20, param('loop', 5.5)],
        [30, { type: 'noteMod', notes: [[2, 80.5, 1]] }], [40, param('loop', 1)]],
});
for (let filter = 0; filter <= 8; filter++) {
    compare('echo', {
        blocks: 160, tol: 1e-6, inHeap: filter % 2 === 1,
        input: (b, i, ch) => b < 20 ? 0.5 * Math.sin((b * N + i) * (ch ? 0.13 : 0.1)) : 0,
        script: [[0, param('delay', 3.25)], [0, param('filter', filter)], [0, param('cutoff', 1700)],
            [0, param('feedback', 0.8)], [5, param('mode', 1)], [10, param('delay', 7.1)],
            [20, param('cutoff', 500)], [30, param('unit', 3)], [30, param('delay', 0)],
            [40, { type: 'bpm', value: 300 }], [50, param('unit', 0)], [70, param('filter', (filter + 4) % 9)],
            [100, param('wet', 0.1)], [110, param('feedback', 0.99)]],
    });
}
compare('echo', { blocks: 10 });

// OSC: every waveform, duty sweeps, glides, release, voice stealing, polyphony changes
for (const wave of [0, 1, 2, 3, 4, 11, 12]) {
    compare('osc', {
        blocks: 160,
        script: [
            [0, param('wave', wave)], [0, param('polyphony', 3)], [0, param('attack', 0.005)], [0, param('release', 0.05)],
            [0, noteOn(1, 60)], [3, noteOn(2, 64.5, 0.4)], [5, param('duty', 20)],
            [8, { type: 'noteMod', notes: [[1, 67, 0.3], [2, 52, 1]] }], [12, noteOn(3, 72)], [14, noteOn(4, 40)],
            [20, param('duty', 85)], [30, { type: 'noteOff', id: 3 }], [40, param('sustain', 0.3)],
            [60, param('polyphony', 1)], [70, { type: 'allOff' }], [80, noteOn(5, 100, 1)], [100, { type: 'noteOff', id: 5 }],
        ],
    });
}

// Shared stereo modulation, multiple voices, live changes and through-zero FM.
for (const wave of [0, 2, 3, 11, 12]) {
    compare('osc', {
        blocks: 100, tol: 1e-5, inHeap: true,
        input: (b, i, ch) => 0.5 * Math.sin((b * N + i) * (ch ? 0.07 : 0.11)),
        script: [
            [0, param('wave', wave)], [0, param('polyphony', 3)],
            [0, noteOn(1, 60)], [3, noteOn(2, 72)],
            [5, param('modulation', 50)], [5, param('frequencyModulation', 5000)],
            [30, param('frequencyModulation', 0)], [40, param('modulation', 0)],
            [60, { type: 'noteOff', id: 1 }], [70, 'panic'],
        ],
    });
}

function oscModulationGraph(opts, depth) {
    const { dsp, graph, render } = dspTestHost(opts);
    const mod = dsp.create('osc'), carrier = dsp.create('osc');
    mod.connect(carrier); carrier.connect(dsp.destination);
    for (const node of [mod, carrier]) node.param('wave', 0);
    carrier.param('modulation', depth);
    carrier.param('frequencyModulation', depth * 10);
    mod.send(noteOn(1, 60));
    carrier.send(noteOn(2, 69));
    carrier.send(noteOn(3, 72));
    const samples = [];
    for (let b = 0; b < 30; b++) samples.push(...render().L);
    if (opts.heap) assert.ok(graph.prog, 'OSC modulation graph uses native rendering');
    mod.destroy(); carrier.destroy();
    return samples;
}
{
    const js = oscModulationGraph({}, 100);
    const native = oscModulationGraph({ kernels: WASM, heap }, 100);
    const dry = oscModulationGraph({}, 0);
    assert.ok(native.every((v, i) => Math.abs(v - js[i]) < 1e-5), 'native OSC modulation graph matches JS');
    assert.ok(js.some((v, i) => Math.abs(v - dry[i]) > 0.01), 'OSC audio cable changes the carrier');
}

// Split sine duty endpoints, narrow lobes and switching between pitched and noise rendering.
compare('osc', {
    opts: { seed: 2468 },
    blocks: 480,
    script: [
        [0, param('wave', 11)], [0, noteOn(1, 60, 1, 0.25)],
        [20, param('duty', 0)], [100, param('duty', 100)], [180, param('duty', 50)],
        [260, param('duty', 0.1)], [340, param('duty', 99.9)],
        [420, param('wave', 5)], [440, param('wave', 11)],
    ],
});

// OSC envelope curves: analog / inverse shapes, live curve and time changes, release from mid-stage
compare('osc', {
    blocks: 200,
    script: [
        [0, param('polyphony', 4)], [0, param('attack', 0.02)], [0, param('decay', 0.05)], [0, param('sustain', 0.4)],
        [0, param('release', 0.08)], [0, param('atkCurve', 100)], [0, param('decCurve', -60)], [0, param('relCurve', 75)],
        [0, noteOn(1, 60)], [2, noteOn(2, 67, 0.7)], [3, { type: 'noteOff', id: 2 }], [5, param('atkCurve', -100)],
        [6, noteOn(3, 72)], [8, param('decCurve', 100)], [10, param('decay', 0.2)], [30, { type: 'noteOff', id: 1 }],
        [33, param('relCurve', -40)], [36, param('release', 0.3)], [60, param('sustain', 0)], [70, { type: 'noteOff', id: 3 }],
        [120, noteOn(4, 50, 1)], [121, param('atkCurve', 0.4)], [130, { type: 'noteOff', id: 4 }], [131, noteOn(4, 52)],
    ],
});

// OSC start phase (MODMIDI phase): wrapped into [0, 1), invalid -> 0, retrigger takes the new phase
for (const wave of [0, 1, 2, 3, 4, 11, 12]) {
    compare('osc', {
        blocks: 60,
        script: [
            [0, param('wave', wave)], [0, param('polyphony', 4)], [0, param('attack', 0.001)],
            [0, noteOn(1, 60, 0.8, 0.25)], [2, noteOn(2, 64, 0.6, 0.5)], [4, noteOn(3, 67, 0.7, 1.75)],
            [6, noteOn(4, 48, 0.9, -0.3)], [10, noteOn(1, 60, 0.8, 0.9)], [20, noteOn(2, 64, 0.6, NaN)],
        ],
    });
}

// OSC noise colours: same seed -> same noise (xorshift32 in both), voices share the generator
for (let wave = 5; wave <= 9; wave++) {
    const w = compare('osc', {
        opts: { seed: 1234 + wave },
        blocks: 80,
        tol: 0,
        script: [
            [0, param('wave', wave)], [0, param('polyphony', 3)], [0, noteOn(1, 60)], [2, noteOn(2, 30, 0.5)],
            [10, noteOn(3, 90)], [12, noteOn(4, 50)], [30, { type: 'noteOff', id: 2 }], [60, { type: 'allOff' }], [62, noteOn(5, 70)],
        ],
    });
    assert.equal(w, 0, `noise ${wave} bit-identical`);
}

compare('osc', {
    opts: { seed: 5678 },
    blocks: 180,
    tol: 1e-7,
    script: [
        [0, param('wave', 10)], [0, param('polyphony', 4)],
        [0, noteOn(1, 0)], [0, noteOn(2, 60.25)], [2, noteOn(3, 127)],
        [10, { type: 'noteMod', notes: [[1, 90.5, 0.8], [2, 24, 0.6]] }],
        [35, param('wave', 5)], [45, param('wave', 10)],
        [60, noteOn(2, 48)], [70, { type: 'noteOff', id: 1 }],
        [110, { type: 'allOff' }], [120, noteOn(4, 72)],
    ],
});

// FILTER: every type, cascaded slopes, drive, the deterministic LFO shapes, tail without input
const rnd = noise(7);
const buzz = Array.from({ length: 4096 }, () => rnd());
const signal = (b, i, c) => 0.6 * buzz[(b * N + i + c * 333) % 4096] + 0.4 * Math.sin((b * N + i) * 0.05);
for (let type = 0; type <= 12; type++) {
    compare('filter', {
        input: (b, i, c) => (b < 100 ? signal(b, i, c) : 0),
        blocks: 160,
        tol: 2e-5,
        inHeap: type % 2 === 1,
        script: [
            [0, param('type', type)], [0, param('resonance', 0.7)], [0, param('slope', type % 4)], [0, param('gain', 9)],
            [0, param('cutoff', 900)], [0, param('vowel', 1.6)], [10, param('drive', 0.5)], [20, param('lfoDepth', 1.5)],
            [20, param('lfoRate', 3)], [40, param('lfoShape', 1)], [60, param('lfoShape', 2)], [80, param('lfoShape', 3)],
            [85, param('lfoShape', 6)],
            [90, param('cutoff', 4000)], [95, param('mix', 0.6)], [96, param('level', 0.8)],
        ],
    });
}
// no input at all: rings out, then reports silence
compare('filter', { blocks: 40, script: [[0, param('resonance', 0.95)]] });
// type change across families resets the state
compare('filter', {
    input: signal, blocks: 60,
    script: [[0, param('type', 0)], [20, param('type', 9)], [40, param('type', 10)], [50, param('type', 3)]],
});
// Independent Q/gain caches must follow edits and SVF/EQ type changes during cutoff modulation.
compare('filter', {
    input: signal, blocks: 140, tol: 2e-5, inHeap: true,
    script: [
        [0, param('lfoDepth', 2)], [0, param('lfoRate', 20)],
        [4, param('resonance', 0.8)], [12, param('gain', 12)], [20, param('type', 6)],
        [28, param('type', 7)], [36, param('gain', -18)], [44, param('type', 8)],
        [52, param('resonance', 0.2)], [60, param('type', 9)], [68, param('type', 0)],
        [68, param('slope', 3)],
    ],
});

// REVERB: sleeping, waking, seed swap (with fade), salt, freeze, size/predelay glides, mono-ish input
compare('reverb', {
    input: (b, i, c) => (b >= 5 && b < 40 ? signal(b, i, c) : 0),
    blocks: 400,
    tol: 1e-4,
    inHeap: true,
    script: [
        [0, param('decay', 1.2)], [10, param('size', 0.9)], [20, param('seed', 7)], [30, param('predelay', 0.1)],
        [45, param('mod', 1)], [50, param('damp', 0.1)], [60, param('freeze', 1)], [90, param('freeze', 0)],
        [100, param('width', 0.3)], [110, param('mix', 1)], [120, param('lowCut', 400)], [130, param('highCut', 3000)],
    ],
});
compare('reverb', {
    opts: { salt: 3 },
    input: (b, i, c) => (b < 20 ? signal(b, i, 0) : 0),
    blocks: 120,
    tol: 1e-4,
    script: [[0, param('seed', 42)], [0, param('diffusion', 0.2)], [0, param('early', 1)], [60, param('seed', 43)]],
});
// asleep: no input at all keeps it silent
compare('reverb', { blocks: 10 });

// WAVESHAPER: curves (rounded points), both ranges, oversampling, drive / mix / level glides
const curve = { points: [{ x: 0, y: 0, r: 0 }, { x: 0.3, y: 0.8, r: 0.6 }, { x: 0.6, y: 0.2, r: 1 }, { x: 1, y: 1, r: 0 }] };
for (let os = 0; os <= 2; os++) {
    compare('waveshaper', {
        input: signal,
        blocks: 80,
        inHeap: os === 1,
        script: [
            [0, param('oversample', os)], [0, { type: 'curve', curve }], [5, param('drive', 12)], [20, param('range', 1)],
            [30, param('mix', 50)], [40, param('level', 0.5)], [50, param('range', 0)], [60, param('drive', -6)],
        ],
    });
}
compare('waveshaper', { blocks: 4 }); // nothing connected: silent
// silent input blocks in between (a source reporting silence): both twins ring out alike, then go silent
for (let os = 0; os <= 2; os++) {
    compare('waveshaper', {
        input: (b, i, ch) => signal(b, i, ch) + 0.3, gaps: (b) => (b >= 20 && b < 24) || b >= 40, blocks: 200,
        script: [[0, param('oversample', os)], [0, { type: 'curve', curve }], [0, param('mix', 70)]],
    });
}

// DISTORTION: all transfer types, quantization, hold clocks and live controller edits.
for (let type = 0; type < 12; type++) {
    compare('distortion', {
        input: (b, i, c) => signal(b, i, c) * 3,
        gaps: (b) => b >= 65 && b < 75,
        blocks: 100,
        inHeap: type % 2 === 0,
        script: [
            [0, param('type', type)], [0, param('power', 4)], [0, param('frequency', 11025)],
            [10, param('bits', 8)], [20, param('power', 12)], [30, param('frequency', 1)],
            [35, param('frequency', 1)], [40, param('frequency', 0)], [50, param('bits', 1)],
            [60, param('bits', 16)], [60, param('frequency', 9000)], [80, 'panic'],
        ],
    });
}
compare('distortion', { blocks: 4 });
for (const sr of [44100, 96000]) {
    globalThis.sampleRate = sr;
    const Native = wasmKernels(x, sr).kernels.distortion;
    try {
        for (let bits = 1; bits <= 16; bits++) {
            const js = new KERNELS.distortion(), native = new Native();
            for (const k of [js, native]) {
                k.param('bits', bits); k.param('frequency', 11025); k.param('power', 6);
            }
            for (let type = 0; type < 12; type++) {
                js.param('type', type); native.param('type', type);
                const input = [stereo()];
                for (let c = 0; c < 2; c++) for (let i = 0; i < N; i++) input[0][c][i] = Math.sin((i + type * N) * 0.137 + c);
                const a = [stereo()], b = [stereo()];
                assert.equal(native.process(input, b), js.process(input, a));
                for (let c = 0; c < 2; c++) for (let i = 0; i < N; i++) {
                    assert.ok(Math.abs(a[0][c][i] - b[0][c][i]) < 1e-6, `${sr} Hz, type ${type}, ${bits} bits: native parity`);
                }
            }
            native.destroy();
        }
    } finally {
        globalThis.sampleRate = 48000;
    }
}
{
    const { dsp, graph, render } = dspTestHost({ kernels: WASM, heap });
    const osc = dsp.create('osc'), fx = dsp.create('distortion');
    osc.connect(fx); fx.connect(dsp.destination);
    fx.param('type', 8); fx.param('power', 8); fx.param('frequency', 10000);
    osc.send(noteOn(1, 60));
    const { L } = render(10);
    assert.ok(graph.prog, 'DISTORTION keeps the complete audio graph native');
    assert.ok(L.some((v) => Math.abs(v) > 0.01));
    dsp.panic();
    assert.ok(render().L.every((v) => v === 0), 'native panic clears the distortion hold');
    osc.destroy(); fx.destroy();
}

// VIBRATO: both waveforms, phase, BPM sync, live edits (waveform switch glide), gaps and panic.
for (const wave of [0, 1]) {
    compare('vibrato', {
        input: signal,
        gaps: (b) => b >= 120 && b < 130,
        blocks: 400,
        inHeap: wave === 1,
        script: [
            [0, param('wave', wave)], [0, param('phase', 0.3)], [0, param('freq', 7)], [0, param('amp', 80)],
            [10, param('tilt', -100)], [30, param('tilt', 100)], [110, param('tilt', 0)],
            [20, param('amp', 200)], [40, param('wave', 1 - wave)], [60, param('unit', 2)], [60, { type: 'bpm', value: 140 }],
            [90, param('unit', 0)], [90, param('freq', 0.05)], [150, param('phase', 0.9)], [200, 'panic'], [260, param('amp', 0)],
        ],
    });
}
compare('vibrato', { blocks: 4 });
{
    const { dsp, graph, render } = dspTestHost({ kernels: WASM, heap });
    const osc = dsp.create('osc'), fx = dsp.create('vibrato');
    osc.connect(fx); fx.connect(dsp.destination);
    fx.param('amp', 100);
    osc.send(noteOn(1, 60));
    const { L } = render(10);
    assert.ok(graph.prog, 'VIBRATO keeps the complete audio graph native');
    assert.ok(L.some((v) => Math.abs(v) > 0.01));
    osc.send({ type: 'allOff' });
    dsp.panic();
    assert.ok(render().L.every((v) => v === 0), 'native panic empties the vibrato delay line');
    osc.destroy(); fx.destroy();
}

// BUS, AMP, OUT: the small kernels of the native graph
compare('bus', { input: signal, blocks: 4 });
compare('bus', { blocks: 2 });
compare('amp', {
    input: signal, blocks: 40,
    script: [[0, param('amp', 2.5)], [5, param('pan', -0.4)], [10, param('inverse', 1)], [20, param('pan', 0.7)], [30, param('amp', 0.25)]],
});
compare('amp', {
    input: signal, gaps: b => b >= 10 && b < 30, blocks: 80,
    script: [[0, param('multiply', 128)], [0, param('dcOffset', -0.5)],
        [5, param('multiply', 2)], [15, param('dcOffset', 0)], [40, param('dcOffset', 0.25)]],
});
compare('amp', {
    input: signal, gaps: b => b >= 10 && b < 15, blocks: 40, inHeap: true,
    script: [[0, param('absoluteVoltage', 1)], [5, param('amp', 0.25)], [8, param('dcOffset', -0.125)],
        [15, param('inverse', 1)], [20, param('pan', 0.5)], [25, param('absoluteVoltage', 0.49)],
        [30, param('absoluteVoltage', 0.5)], [35, param('absoluteVoltage', 0)]],
});
compare('out', { input: signal, blocks: 30, script: [[0, param('volume', 0.5)], [10, param('volume', 0.9)], [20, param('bpm', 140)]] });
compare('out', { input: signal, blocks: 10 }); // no volume message yet: starts at the target
compare('dcblock', { input: (b, i, ch) => signal(b, i, ch) + 0.3, blocks: 60, tol: 1e-6 });
compare('dcblock', { blocks: 2 });
// silent input blocks in between (a source reporting silence): both twins ring out alike, then go silent
compare('dcblock', { input: (b, i, ch) => signal(b, i, ch) + 0.3, gaps: (b) => (b >= 20 && b < 24) || b >= 40, blocks: 200, tol: 1e-6 });
// EQ: band gains glide, Q change recomputes all, level glide, ring-out after the input stops
compare('eq', {
    input: (b, i, ch) => (b < 60 ? signal(b, i, ch) : 0), blocks: 120,
    script: [[0, param('b3', 9)], [0, param('b8', -12)], [5, param('b12', 6)], [15, param('q', 0.7)], [20, param('level', -6)], [30, param('b8', 0)], [40, param('b0', 12)]],
});
// Both smooth shelves match during boost/cut automation, Q changes and a return to flat.
compare('eq', {
    input: signal, blocks: 180,
    script: [[0, param('b0', 12)], [0, param('b15', -12)], [20, param('q', 8)],
        [40, param('b0', -12)], [40, param('b15', 12)], [70, param('q', 0.5)],
        [90, param('b0', 0)], [90, param('b15', 0)]],
});
{ // input disconnected: rings out, then reports silence like the JS kernel
    let n = 0;
    compare('eq', { input: null, blocks: 3 });
    const js = new KERNELS.eq();
    js.message(param('b5', 12));
    js.process([[Float32Array.from({ length: N }, (_, i) => Math.sin(i))]], [stereo()]);
    while (js.process([[]], [stereo()]) !== false && n < 5000) n++;
    assert.ok(n > 0 && n < 5000, `EQ rings out for ${n} blocks, then is silent`);
    // the same in C++: identical samples and the same block where it turns silent
    const a = new KERNELS.eq(), w = new WASM.eq();
    for (const k of [a, w]) { k.message(param('b2', 12)); k.message(param('q', 6)); }
    let worst = 0, endA = -1, endW = -1;
    for (let b = 0; b < 4000 && (endA < 0 || endW < 0); b++) {
        const ins = b < 20 ? [[Float32Array.from({ length: N }, (_, i) => signal(b, i, 0)), Float32Array.from({ length: N }, (_, i) => signal(b, i, 1))]] : [[]];
        const oa = [stereo()], ow = [stereo()];
        const ra = endA < 0 ? a.process(ins, oa) !== false : false;
        const rw = endW < 0 ? w.process(ins, ow) !== false : false;
        if (!ra && endA < 0) endA = b;
        if (!rw && endW < 0) endW = b;
        if (ra && rw) for (let c = 0; c < 2; c++) for (let i = 0; i < N; i++) worst = Math.max(worst, Math.abs(oa[0][c][i] - ow[0][c][i]));
    }
    assert.ok(endA > 20, 'rings out after the input stops');
    assert.equal(endW, endA, 'C++ turns silent at the same block');
    assert.ok(worst < 1e-5, `ring-out parity ${worst}`);
}

// FILTER random LFO shapes use a different random source: only check they stay sane
{
    const f = new WASM.filter();
    f.message(param('lfoShape', 5));
    f.message(param('lfoDepth', 2));
    f.message(param('lfoRate', 30));
    const out = [stereo()];
    let peak = 0;
    for (let b = 0; b < 200; b++) {
        const [L, R] = stereo();
        for (let i = 0; i < N; i++) L[i] = R[i] = signal(b, i, 0);
        f.process([[L, R]], out);
        for (const v of out[0][0]) { assert.ok(Number.isFinite(v)); peak = Math.max(peak, Math.abs(v)); }
    }
    assert.ok(peak > 0.01 && peak < 10, `random LFO output is sane (${peak})`);
    f.destroy();
}

// PANIC: every audio kernel drops its sounding state at once (both twins alike): echo / reverb tails,
// delay lines, voices and filter memory are gone, the next input starts from scratch
{
    const burst = (b, i, ch) => (b < 15 || b >= 40) ? 0.5 * Math.sin((b * N + i) * (ch ? 0.13 : 0.1)) : 0;
    const cases = {
        delay: [[0, param('left', 20)], [0, param('right', 25)]],
        echo: [[0, param('delay', 30)], [0, param('feedback', 0.95)], [0, param('filter', 3)]],
        reverb: [[0, param('size', 0.9)]],
        filter: [[0, param('resonance', 0.9)]],
        eq: [],
        dcblock: [],
        waveshaper: [],
        modulator: [[0, param('type', 1)]],
        osc: [[0, param('release', 2)], [0, noteOn(1, 60)], [10, { type: 'noteOff', id: 1 }]],
    };
    for (const [kind, script] of Object.entries(cases)) {
        const input = kind === 'osc' ? null : burst;
        compare(kind, { blocks: 60, input, script: [...script, [20, 'panic']] });
        const k = new KERNELS[kind]();
        for (let b = 0; b < 40; b++) {
            if (b === 20) k.panic();
            const out = [stereo()];
            let ins = [[]];
            if (input) {
                const [L, R] = stereo();
                for (let i = 0; i < N; i++) { L[i] = input(b, i, 0); R[i] = input(b, i, 1); }
                ins = [[L, R]];
            }
            for (const [w, m] of script) if (w === b) k.message(m);
            const sounding = k.process(ins, out) !== false && out[0].some((ch) => ch.some((v) => Math.abs(v) > 1e-9));
            if (b === 18 && ['delay', 'echo', 'reverb', 'osc'].includes(kind)) assert.ok(sounding, `${kind}: still sounding before the panic`);
            if (b >= 20) assert.ok(!sounding, `${kind}: silent after the panic (block ${b})`);
        }
    }
}

// ---- in the graph: buffers in the heap, same audio as the JS graph ----
function patchUp(dsp) {
    const o = dsp.create('osc');
    const f = dsp.create('filter');
    const w = dsp.create('waveshaper');
    const r = dsp.create('reverb');
    const amp = dsp.create('amp');
    o.connect(f); f.connect(w); w.connect(r); r.connect(amp); amp.connect(dsp.destination);
    o.connect(dsp.destination); // two sources into the master: summed in heap buffers
    o.param('wave', 3);
    f.param('cutoff', 1200);
    f.param('resonance', 0.6);
    w.param('drive', 6);
    r.param('mix', 0.5);
    o.send(noteOn(1, 57));
    o.send(noteOn(2, 64));
    return { o, f, w, r };
}
{
    const J = dspTestHost();
    const W = dspTestHost({ heap, kernels: WASM });
    const jn = patchUp(J.dsp);
    const nodes = patchUp(W.dsp);
    W.render(0); // nothing rendered yet: the views were made before the reverb grew the memory
    W.graph.render(new Float32Array(128), new Float32Array(128));
    J.graph.render(new Float32Array(128), new Float32Array(128));
    assert.ok(W.graph.nodes.get(nodes.o.h).outs[0][0].buffer === x.memory.buffer, 'node buffers live in wasm memory');
    let worst = 0;
    const growAt = 50;
    const extra = [];
    for (let b = 0; b < 300; b++) {
        if (b === 120) for (const o of [jn.o, nodes.o]) o.send({ type: 'noteOff', id: 1 });
        if (b === growAt) {
            // allocate enough reverbs (≈1 MB each) to grow the memory: the graph must remap its views
            const before = x.memory.buffer.byteLength;
            for (let i = 0; i < 40; i++) extra.push(W.dsp.create('reverb'));
            assert.ok(x.memory.buffer.byteLength > before, 'memory grew');
        }
        const j = J.render();
        const w = W.render();
        let d = 0;
        for (let i = 0; i < N; i++) d = Math.max(d, Math.abs(j.L[i] - w.L[i]), Math.abs(j.R[i] - w.R[i]));
        if (d > 1e-4 && worst <= 1e-4) console.log('first difference at block', b, d);
        worst = Math.max(worst, d);
    }
    assert.ok(worst < 1e-4, `graph output matches the JS engine (max diff ${worst})`);
    assert.ok(W.graph.nodes.get(nodes.o.h).outs[0][0].length === 128, 'views remapped after growth');
    // deleting nodes frees their kernels and buffers: create/delete cycles don't grow the memory
    extra.forEach((n) => n.destroy());
    W.render();
    const size = x.memory.buffer.byteLength;
    for (let round = 0; round < 5; round++) {
        const many = Array.from({ length: 40 }, () => W.dsp.create('reverb'));
        W.render();
        many.forEach((n) => n.destroy());
        W.render();
    }
    assert.equal(x.memory.buffer.byteLength, size, 'freed memory is reused');
}

// ---- native graph runner (ms_run): same audio as the per-node path, mode switches keep state ----
{
    class JsOnly extends KERNELS.bus {} // a JS kernel: a graph containing it can't run natively
    const opts = { heap, kernels: { ...WASM, jsonly: JsOnly } };
    const A = dspTestHost(opts); // native whenever possible
    const B = dspTestHost({ ...opts, native: false }); // per-node calls from JS
    const build = (dsp) => {
        const o1 = dsp.create('osc');
        const o2 = dsp.create('osc');
        const f = dsp.create('filter');
        const a = dsp.create('amp');
        const out = dsp.create('out');
        const lfo = dsp.create('lfo'); // modulator: JS, outside the render order
        o1.connect(f); o2.connect(f); // two sources: summed
        f.connect(a); o2.connect(a); a.connect(out); out.connect(dsp.destination);
        lfo.connect(f);
        lfo.routes([{ to: f.h, id: 'cutoff', min: 20, max: 20000, scale: 'log', step: 1 }]);
        lfo.param('rate', 4);
        out.param('volume', 0.7);
        o1.send(noteOn(1, 50)); o2.send(noteOn(1, 57));
        return { o1, o2, f, a, out, lfo };
    };
    const na = build(A.dsp);
    const nb = build(B.dsp);
    // cable scope: the native runner's silent flags give the same stream as the per-node path
    const sa = [], sb = [];
    A.dsp.onScope = (s) => sa.push(...s.v);
    B.dsp.onScope = (s) => sb.push(...s.v);
    A.dsp.scope([na.o1.h, na.f.h, na.a.h, na.lfo.h]);
    B.dsp.scope([nb.o1.h, nb.f.h, nb.a.h, nb.lfo.h]);
    let extraA = null, extraB = null;
    let worst = 0;
    const native = [];
    const peak = [];
    for (let b = 0; b < 400; b++) {
        if (b === 100) { // a JS kernel joins: per-node path, silent flags carried over
            extraA = A.dsp.create('jsonly'); na.o1.connect(extraA); extraA.connect(A.dsp.destination);
            extraB = B.dsp.create('jsonly'); nb.o1.connect(extraB); extraB.connect(B.dsp.destination);
        }
        if (b === 200) { extraA.destroy(); extraB.destroy(); } // native again
        if (b === 250) { na.o1.send({ type: 'noteOff', id: 1 }); nb.o1.send({ type: 'noteOff', id: 1 }); }
        if (b === 260) { na.o2.send({ type: 'allOff' }); nb.o2.send({ type: 'allOff' }); }
        if (b === 300) { na.a.disconnect(na.out); nb.a.disconnect(nb.out); }
        if (b === 320) { na.a.connect(na.out); nb.a.connect(nb.out); na.o2.send(noteOn(2, 60)); nb.o2.send(noteOn(2, 60)); }
        const ra = A.render();
        const ja = Float32Array.from(ra.L);
        const jr = Float32Array.from(ra.R);
        const rb = B.render();
        native.push(!!A.graph.prog);
        peak.push(ja.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
        for (let i = 0; i < N; i++) worst = Math.max(worst, Math.abs(ja[i] - rb.L[i]), Math.abs(jr[i] - rb.R[i]));
    }
    assert.equal(worst, 0, 'the native runner renders exactly what the per-node path renders');
    assert.ok(sa.length > 400 && sa.some((v) => v !== 0), 'scope points were reported');
    assert.deepEqual(sa, sb, 'scope stream is the same in native and per-node mode');
    assert.ok(native[50] && !native[150] && native[250], 'native only while every audio node is C++');
    assert.ok(!B.graph.prog, 'native: false keeps the per-node path');
    assert.ok(peak[50] > 0.01 && peak[150] > 0.01 && peak[240] > 0.01 && peak[350] > 0.01, 'there was sound to compare');
    assert.ok(peak[310] === 0, 'a disconnected chain leaves the master silent');
}

// ---- speed: the same patch rendered by the JS and the C++ kernels ----
function bench(opts) {
    const { dsp, render } = dspTestHost(opts);
    for (let i = 0; i < 16; i++) {
        const o = dsp.create('osc');
        o.param('polyphony', 4);
        o.param('wave', 2);
        const f = dsp.create('filter');
        f.param('type', i % 2 ? 9 : 0);
        f.param('slope', 3);
        const w = dsp.create('waveshaper');
        w.param('oversample', 2);
        o.connect(f); f.connect(w); w.connect(dsp.destination);
        for (let v = 0; v < 4; v++) o.send(noteOn(100 + v, 48 + v * 7, 0.5));
    }
    const r = dsp.create('reverb');
    const src = dsp.create('osc');
    src.connect(r); r.connect(dsp.destination);
    src.send(noteOn(1, 60));
    render(100); // warm up (JIT)
    const t0 = performance.now();
    render(375); // 1 s
    return performance.now() - t0;
}
const msJs = bench();
const msWasm = bench({ heap, kernels: WASM });
console.log(`16 × (OSC 4 voices → FILTER 4-pole → WAVESHAPER 4×) + REVERB, 1 s of audio: JS ${msJs.toFixed(0)} ms, C++/wasm ${msWasm.toFixed(0)} ms (${(msJs / msWasm).toFixed(2)}×)`);
assert.ok(msWasm < 1000, 'wasm renders faster than real time');

// The first note after loading sounds exactly like every later note (JS and C++): a Patch with
// 16 instances of MULTIMIDI -> OSC (Duty Cycle driven by an ENVELOPE) -> DISTORTION -> AMP.
// AMP is passive (not rendered before the first sound): its smoothed gain must not glide from 1.
{
    const inner = {
        modules: [
            { id: 0, type: 'OUT', x: 0, y: 0, values: { volume: 0.8 }, color: null },
            { id: 1, type: 'MULTIMIDI', x: 0, y: 0, values: {}, color: null },
            { id: 2, type: 'OSC', x: 0, y: 0, color: null, values: { polyphony: 1, wave: 0, duty: 50, attack: 0.001, decay: 0.001, sustain: 1, release: 0.009, atkCurve: 100, decCurve: 100, relCurve: 100, gain: 0.5 } },
            { id: 3, type: 'ENVELOPE', x: 0, y: 0, color: null, values: { mode: 0, length: 2302, outController: 2, outMin: 0, outMax: 100, outSmooth: 0 },
                state: { points: [{ x: 0, y: 0.5, r: 0 }, { x: 0.188, y: 0.609, r: 1 }, { x: 0.494, y: 0.577, r: 1 }, { x: 1, y: 0.5, r: 0 }] } },
            { id: 4, type: 'DISTORTION', x: 0, y: 0, values: { type: 8, power: 5.37, bits: 16, frequency: 48000 }, color: null },
            { id: 5, type: 'AMP', x: 0, y: 0, values: { inverse: 0, amp: 0.23, pan: 0, fine: 1 }, color: null },
        ],
        cables: [{ from: 1, to: 2 }, { from: 1, to: 3 }, { from: 3, to: 2 }, { from: 2, to: 4 }, { from: 4, to: 5 }, { from: 5, to: 0 }],
        midiLock: 1,
    };
    for (const [name, opts] of [['JS', undefined], ['C++', { kernels: WASM, heap }]]) {
        const { dsp, render } = dspTestHost(opts);
        const engine = { ctx: { currentTime: 0 }, dsp, createPatch(sink, salt) { return PatchRuntime.create(this, sink, salt); } };
        const root = await PatchRuntime.create(engine, dsp.destination);
        await root.load({
            modules: [
                { id: 0, type: 'OUT', x: 0, y: 0, values: { volume: 0.8 }, color: null },
                { id: 1, type: 'PATCH', x: 0, y: 0, values: { inputModule: 1, instances: 16 }, color: null, state: { maps: [] }, patch: inner },
            ],
            cables: [{ from: 1, to: 0 }],
        });
        const p = root.modules.get(1);
        await p.inst.sync();
        assert.equal(p.inst.clones.length, 15, `${name}: 16 instances`);
        render(100);
        let first = null;
        // 20 notes: every instance's first note, then instances 1..4 a second time
        for (let id = 1; id <= 20; id++) {
            p.inst.noteOn(id, 57, 1);
            const out = new Float32Array(128 * 40);
            for (let b = 0; b < 40; b++) out.set(render(1).L, b * 128);
            render(200);
            p.inst.noteOff(id);
            render(400);
            if (!first) { first = out; continue; }
            const i = out.findIndex((v, j) => Math.abs(v - first[j]) > 1e-6);
            assert.equal(i, -1, `${name}: note ${id} sounds like note 1 (sample ${i}: ${out[i]} vs ${first[i]})`);
        }
        root.destroy();
    }
    console.log('first note after load == later notes (Patch instances, ENVELOPE, AMP) ok');
}

// AMP: the first sound after load or a panic starts at the set gain, then glides as before
for (const [name, K] of [['JS', KERNELS.amp], ['C++', WASM.amp]]) {
    const run = (k) => {
        const i = [new Float32Array(128).fill(1), new Float32Array(128).fill(1)];
        const o = [new Float32Array(128), new Float32Array(128)];
        k.process([i], [o]);
        return o;
    };
    const k = new K({});
    k.param('amp', 0.25);
    assert.equal(run(k)[0][0], 0.25, `${name}: no glide from 1 on the first sound`);
    k.param('amp', 0.5);
    const o = run(k);
    assert.ok(o[0][0] > 0.25 && o[0][0] < 0.5, `${name}: later changes still glide (${o[0][0]})`);
    k.param('amp', 0.75);
    k.panic();
    assert.equal(run(k)[0][0], 0.75, `${name}: after a panic the next sound starts at the set gain`);
}

// Absolute Voltage rectifies each input channel before gain, polarity, pan and output DC offset.
for (const [name, K] of [['JS', KERNELS.amp], ['C++', WASM.amp]]) {
    const k = new K({});
    const samples = [-1, -0.5, 0, 0.25, 1];
    const input = [0, 2].map(offset => Float32Array.from({ length: 128 }, (_, i) => samples[(i + offset) % samples.length]));
    const out = [new Float32Array(128), new Float32Array(128)];
    k.process([input], [out]);
    assert.deepEqual(out, input, `${name}: rectification is off by default`);
    k.param('absoluteVoltage', 1);
    k.process([input], [out]);
    for (let c = 0; c < 2; c++) {
        assert.deepEqual(out[c], input[c].map(Math.abs), `${name}: rectifies both signs independently on channel ${c}`);
    }
    k.process([[input[0]]], [out]);
    assert.deepEqual(out[0], input[0].map(Math.abs), `${name}: rectifies mono input`);
    assert.deepEqual(out[1], out[0], `${name}: rectified mono input is upmixed`);
    k.param('absoluteVoltage', 0);
    k.process([input], [out]);
    assert.deepEqual(out, input, `${name}: disabling rectification restores signed samples`);
    k.param('absoluteVoltage', 1);
    k.param('amp', 2);
    k.param('inverse', 1);
    k.param('pan', 0.5);
    k.param('dcOffset', -0.125);
    k.panic();
    k.process([input], [out]);
    for (let c = 0; c < 2; c++) {
        assert.deepEqual(out[c], input[c].map(v => Math.abs(v) * (c === 0 ? -1 : -2) - 0.125),
            `${name}: rectification precedes gain, Inverse, panning and DC Offset`);
    }
    k.param('dcOffset', 0);
    k.panic();
    assert.equal(k.process([[]], [out]), false, `${name}: rectification does not generate sound without input`);
    k.destroy?.();
}

for (const opts of [{}, { kernels: WASM, heap }, { kernels: WASM, heap, native: false }]) {
    const { dsp, graph, render } = dspTestHost(opts);
    const source = dsp.create('osc');
    const amp = dsp.create('amp');
    source.param('wave', 0);
    source.connect(amp);
    amp.connect(dsp.destination);
    amp.param('absoluteVoltage', 1);
    source.send({ type: 'noteOn', id: 1, pitch: 60, velocity: 1 });
    render(10);
    const check = absolute => {
        const input = graph.nodes.get(source.h).outs[0];
        const output = graph.nodes.get(amp.h).outs[0];
        assert.ok(input[0].some(v => v < 0), 'source includes negative voltage');
        for (let c = 0; c < 2; c++) assert.deepEqual(output[c], absolute ? input[c].map(Math.abs) : input[c]);
    };
    check(true);
    if (opts.kernels && opts.native !== false) assert.ok(graph.prog, 'rectification retains native graph rendering');
    amp.param('absoluteVoltage', 0);
    render();
    check(false);
    source.destroy();
    amp.destroy();
}

// Multiply and DC offset affect both channels; DC continues without an input and fades to silence.
for (const [name, K] of [['JS', KERNELS.amp], ['C++', WASM.amp]]) {
    const k = new K({});
    const out = [new Float32Array(128), new Float32Array(128)];
    const input = [new Float32Array(128).fill(0.01), new Float32Array(128).fill(-0.02)];
    assert.equal(k.process([[]], [out]), false, `${name}: default is silent without input`);
    k.param('multiply', 128);
    k.param('dcOffset', 0.25);
    k.process([input], [out]);
    assert.ok(Math.abs(out[0][0] - (input[0][0] * 128 + 0.25)) < 1e-6);
    assert.ok(Math.abs(out[1][0] - (input[1][0] * 128 + 0.25)) < 1e-6);
    k.process([[]], [out]);
    assert.equal(out[0][0], 0.25, `${name}: DC offset works without input`);
    assert.equal(out[1][0], 0.25);
    k.param('dcOffset', 0);
    k.process([[]], [out]);
    assert.ok(out[0][0] > 0 && out[0][0] < 0.25, `${name}: offset changes are smoothed`);
    for (let i = 0; i < 80; i++) k.process([[]], [out]);
    assert.equal(k.process([[]], [out]), false, `${name}: no offset or input becomes dormant`);
    k.param('pan', 1);
    k.param('dcOffset', -1);
    k.panic();
    k.process([input], [out]);
    assert.equal(out[0][0], -1, `${name}: pan is applied before offset`);
    assert.ok(Math.abs(out[1][0] - (input[1][0] * 128 - 1)) < 1e-6);
    k.destroy?.();
}

for (const opts of [{}, { kernels: WASM, heap }, { kernels: WASM, heap, native: false }]) {
    const h = dspTestHost(opts);
    const amp = h.dsp.create('amp');
    amp.connect(h.dsp.destination);
    assert.equal(h.render().L[0], 0, 'unconnected AMP is silent at default');
    amp.param('dcOffset', -0.25);
    assert.equal(h.render().L[0], -0.25, 'DC offset reaches the graph output without input');
    amp.param('dcOffset', 0);
    h.render(100);
    assert.equal(h.render().L[0], 0, 'graph returns to silence after DC offset fades out');
    amp.destroy();
}

console.log('wasm tests passed');
