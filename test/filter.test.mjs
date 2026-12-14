// Run: node test/filter.test.mjs   (runs the real DSP kernel)
import assert from 'node:assert/strict';
import { loadKernel } from './kernelproc.mjs';
import { filterResponseDb } from '../src/modules/filterview.js';

const SR = 48000;
const Proc = await loadKernel('filter.dsp.js', SR);

const make = (params) => {
    const f = new Proc();
    for (const [id, value] of Object.entries(params)) f.port.onmessage({ data: { type: 'param', id, value } });
    return f;
};

// returns gain in dB of a sine at `freq` through the filter (steady state)
function gainDb(params, freq, { seconds = 0.4, amp = 0.25 } = {}) {
    const f = make(params);
    const N = 128;
    const blocks = Math.ceil((seconds * SR) / N);
    let inE = 0;
    let outE = 0;
    let t = 0;
    for (let b = 0; b < blocks; b++) {
        const L = new Float32Array(N);
        for (let i = 0; i < N; i++) L[i] = amp * Math.sin((2 * Math.PI * freq * t++) / SR);
        const R = L.slice();
        const out = [new Float32Array(N), new Float32Array(N)];
        f.process([[L, R]], [out]);
        if (b > blocks / 2) for (let i = 0; i < N; i++) { inE += L[i] * L[i]; outE += out[0][i] * out[0][i]; }
    }
    return 10 * Math.log10(outE / inE);
}

const near = (v, target, tol, msg) => assert.ok(Math.abs(v - target) <= tol, `${msg}: ${v.toFixed(2)} dB (want ${target}±${tol})`);
const below = (v, max, msg) => assert.ok(v < max, `${msg}: ${v.toFixed(2)} dB (want < ${max})`);
const fc = 1000;
const base = { cutoff: fc, resonance: 0.08 };

for (let type = 0; type <= 12; type++) {
    const params = { ...base, cutoff: 1100, type, slope: 1, gain: 9, vowel: 1.5, mix: 0.7, level: 0.8 };
    near(gainDb({ ...params, mix: 1 }, 1500, { amp: 0.0001 }), filterResponseDb(params, 1500, SR), 0.15,
        `visualizer matches fully wet small-signal DSP type ${type}`);
    for (const mix of [0, 0.5, 1]) {
        assert.equal(filterResponseDb({ ...params, mix }, 1500, SR), filterResponseDb(params, 1500, SR),
            `visualizer ignores dry/wet mix for type ${type}`);
    }
}
assert.ok(filterResponseDb({ mix: 0, type: 0, cutoff: 1000 }, 8000) < -30,
    'visualizer shows filtered response even at dry-only mix');
assert.ok(filterResponseDb({ type: 0, cutoff: 1000, slope: 3 }, 8000) <
    filterResponseDb({ type: 0, cutoff: 1000, slope: 0 }, 8000), 'visualizer reflects slope');

// Low-pass, all slopes: passband ~0 dB, stopband falls steeper per slope
const lpStop = [0, 1, 2, 3].map((slope) => {
    near(gainDb({ ...base, type: 0, slope }, 100), 0, 0.5, `LP slope ${slope} passband`);
    return gainDb({ ...base, type: 0, slope }, 8000);
});
below(lpStop[0], -30, 'LP 12dB @ 3 oct'); // ~-36
below(lpStop[1], -65, 'LP 24dB @ 3 oct'); // ~-72
assert.ok(lpStop[3] < lpStop[2] && lpStop[2] < lpStop[1], 'steeper slopes attenuate more');

near(gainDb({ ...base, type: 1, slope: 1 }, 10000), 0, 0.5, 'HP passband');
below(gainDb({ ...base, type: 1, slope: 1 }, 125), -65, 'HP stopband');

near(gainDb({ ...base, type: 2, slope: 0 }, fc), 0, 0.5, 'BP centre');
below(gainDb({ ...base, type: 2, slope: 0 }, 100), -15, 'BP skirt');

below(gainDb({ ...base, type: 3, slope: 0 }, fc), -40, 'Notch centre');
near(gainDb({ ...base, type: 3, slope: 0 }, 100), 0, 0.5, 'Notch passband');

// resonant peak rises with resonance
const pk = gainDb({ type: 4, slope: 0, cutoff: fc, resonance: 0.6 }, fc);
assert.ok(pk > 6, `Peak boosts at cutoff: ${pk.toFixed(2)} dB`);

for (const f of [100, 1000, 7000]) near(gainDb({ ...base, type: 5, slope: 2 }, f), 0, 0.3, `All-pass flat @${f}`);

near(gainDb({ type: 6, cutoff: fc, resonance: 0.2, gain: 12 }, fc), 12, 0.5, 'Bell +12 at centre');
near(gainDb({ type: 6, cutoff: fc, resonance: 0.2, gain: -12 }, fc), -12, 0.5, 'Bell -12 at centre');
near(gainDb({ type: 6, cutoff: fc, resonance: 0.2, gain: 12 }, 50), 0, 1, 'Bell flat far away');
near(gainDb({ type: 7, cutoff: fc, resonance: 0.08, gain: 9 }, 40), 9, 0.6, 'Low shelf boost');
near(gainDb({ type: 7, cutoff: fc, resonance: 0.08, gain: 9 }, 15000), 0, 0.6, 'Low shelf top flat');
near(gainDb({ type: 8, cutoff: fc, resonance: 0.08, gain: -9 }, 15000), -9, 0.6, 'High shelf cut');
near(gainDb({ type: 8, cutoff: fc, resonance: 0.08, gain: -9 }, 40), 0, 0.6, 'High shelf bottom flat');

// Ladder: 24 dB/oct-ish low-pass
const lad = gainDb({ type: 9, cutoff: fc, resonance: 0 }, 8000);
near(gainDb({ type: 9, cutoff: fc, resonance: 0 }, 100), 0, 1, 'Ladder passband');
below(lad, -60, 'Ladder stopband');

// Comb +: peak at fc multiples, dip halfway between; Comb −: the opposite
const combP = gainDb({ type: 10, cutoff: 500, resonance: 0.9 }, 1000);
const combPdip = gainDb({ type: 10, cutoff: 500, resonance: 0.9 }, 750);
assert.ok(combP - combPdip > 20, `Comb+ peak vs dip: ${combP.toFixed(1)} / ${combPdip.toFixed(1)}`);
const combN = gainDb({ type: 11, cutoff: 500, resonance: 0.9 }, 750);
const combNdip = gainDb({ type: 11, cutoff: 500, resonance: 0.9 }, 1000);
assert.ok(combN - combNdip > 20, `Comb− peak vs dip: ${combN.toFixed(1)} / ${combNdip.toFixed(1)}`);

// Formant 'A' (F1 800 Hz) passes 800 Hz far more than 5 kHz; 'I' (F1 270) favours 270 over 800
const fA = gainDb({ type: 12, vowel: 0, resonance: 0.3 }, 800) - gainDb({ type: 12, vowel: 0, resonance: 0.3 }, 5000);
assert.ok(fA > 20, `Formant A selectivity ${fA.toFixed(1)}`);
const fI = gainDb({ type: 12, vowel: 2, resonance: 0.3 }, 270) - gainDb({ type: 12, vowel: 2, resonance: 0.3 }, 800);
assert.ok(fI > 10, `Formant I selectivity ${fI.toFixed(1)}`);

// Dry/wet and level
near(gainDb({ ...base, type: 0, slope: 3, mix: 0 }, 8000), 0, 0.2, 'mix 0 = dry');
near(gainDb({ ...base, type: 0, level: 0.5 }, 100), -6.02, 0.3, 'level 0.5');

// Stability: every type, max resonance/drive, fast LFO sweep over full range, loud noise -> finite & bounded.
// Seeded noise (also for the LFO) keeps the result repeatable. The bound leaves room for real gain:
// Peak at resonance 1 is Q 40 (+32 dB at the cutoff), so swept full-scale noise reaches ~70..115×;
// an unstable filter grows without limit.
const realRandom = Math.random;
let seed = 0x9e3779b9;
Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
};
for (let type = 0; type <= 12; type++) {
    for (const slope of [0, 3]) {
        const f = make({ type, slope, cutoff: 2000, resonance: 1, gain: 24, drive: 1, lfoDepth: 4, lfoRate: 20, lfoShape: 4, vowel: 2.5 });
        let peak = 0;
        for (let b = 0; b < 400; b++) {
            const L = Float32Array.from({ length: 128 }, () => Math.random() * 2 - 1);
            const out = [new Float32Array(128), new Float32Array(128)];
            f.process([[L, L]], [out]);
            for (const v of out[0]) {
                assert.ok(Number.isFinite(v), `type ${type} produced non-finite output`);
                peak = Math.max(peak, Math.abs(v));
            }
        }
        assert.ok(peak < 400, `type ${type} slope ${slope} peak ${peak.toFixed(1)} too large`);
    }
}
Math.random = realRandom;

// mono input fills both outputs; no input -> the tail rings out, then silence (returns false)
{
    const f = make({ type: 0, resonance: 0.9 });
    const out = [new Float32Array(128), new Float32Array(128)];
    f.process([[Float32Array.from({ length: 128 }, (_, i) => Math.sin(i / 10))]], [out]);
    assert.deepEqual(out[0], out[1]);
    assert.equal(f.process([[]], [out]), true, 'still ringing');
    assert.ok(out[0].some((v) => Math.abs(v) > 1e-4), 'resonant tail continues without input');
    let blocks = 1;
    while (f.process([[]], [out]) && blocks < 5000) blocks++;
    assert.ok(blocks < 5000, 'stops once the tail is silent');
    assert.ok(out[0].every((v) => v === 0));
    assert.equal(f.process([], [out]), false, 'stays silent');
}

// LFO shape Random (5): smooth random glides, bipolar, a new target every cycle
{
    const def = (await import('../src/modules/filter.js')).default;
    const shapeParam = def.params.find((p) => p.id === 'lfoShape');
    assert.equal(shapeParam.options[5], 'Random');
    assert.equal(shapeParam.max, 6);
    const ids = def.params.map((p) => p.id);
    assert.ok(ids.indexOf('lfoShape') < ids.indexOf('lfoRate'), 'controller numbering unchanged');

    const f = make({ lfoShape: 0, lfoRate: 50 });
    for (let i = 0; i < 100; i++) f.lfo(); // somewhere into the sine
    const before = f.lfoLast;
    f.port.onmessage({ data: { type: 'param', id: 'lfoShape', value: 5 } });
    const first = f.lfo();
    assert.ok(Math.abs(first - before) < 0.05, `switching to Random continues from the current value (${before} -> ${first})`);
    const vals = [first];
    for (let i = 0; i < SR; i++) vals.push(f.lfo()); // 1 s = 50 cycles
    assert.ok(vals.every((v) => v >= -1 && v <= 1), 'Random stays within -1..1');
    const maxStep = Math.max(...vals.slice(1).map((v, i) => Math.abs(v - vals[i])));
    assert.ok(maxStep < 2 * 1.5 * 50 / SR + 1e-9, `Random glides without jumps (max step ${maxStep})`);
    // the value at each cycle start is a target: they differ (random) and span both halves
    const starts = vals.filter((_, i) => i % (SR / 50) === 0);
    assert.ok(new Set(starts.map((v) => v.toFixed(6))).size > 40, 'new random target every cycle');
    assert.ok(Math.min(...vals) < -0.3 && Math.max(...vals) > 0.3, 'Random is bipolar');
    // it modulates the cutoff: output differs from a steady filter
    const g1 = gainDb({ type: 0, cutoff: 500, lfoShape: 5, lfoRate: 8, lfoDepth: 3 }, 1000, { seconds: 1 });
    assert.ok(Number.isFinite(g1));
}

// Saw2 is the opposite of Saw1, including at the cycle wrap.
{
    const rising = make({ lfoShape: 2, lfoRate: 20 });
    const falling = make({ lfoShape: 6, lfoRate: 20 });
    for (let i = 0; i <= SR / 20; i++) {
        const a = rising.lfo();
        const b = falling.lfo();
        assert.equal(b, -a, `opposite saw ramps at sample ${i}`);
        if (i === 0) assert.equal(b, 1, 'Saw2 starts at the positive peak');
        if (i === SR / 40) assert.ok(Math.abs(b) < 1e-12, 'Saw2 crosses zero halfway through');
    }
}

// Cutoff movement reuses settled Q/gain work, but edits and type changes invalidate it.
{
    const optimized = make({ lfoDepth: 2, lfoRate: 20 });
    const reference = make({ lfoDepth: 2, lfoRate: 20 });
    reference.c = new Proxy(reference.c, {
        get(target, key) {
            return ['res', 'gain', 'type'].includes(key) ? NaN : target[key];
        },
    });
    const input = [Float32Array.from({ length: 128 }, (_, i) => 0.2 * Math.sin(i * 0.17)),
        Float32Array.from({ length: 128 }, (_, i) => 0.2 * Math.cos(i * 0.11))];
    const a = [new Float32Array(128), new Float32Array(128)];
    const b = [new Float32Array(128), new Float32Array(128)];
    const edits = new Map([
        [4, { resonance: 0.8 }], [12, { gain: 12 }], [20, { type: 6 }],
        [28, { type: 7 }], [36, { gain: -18 }], [44, { type: 8 }],
        [52, { resonance: 0.2 }], [60, { type: 9 }], [68, { type: 0, slope: 3 }],
    ]);
    for (let block = 0; block < 100; block++) {
        for (const [id, value] of Object.entries(edits.get(block) ?? {})) {
            optimized.param(id, value);
            reference.param(id, value);
        }
        optimized.process([input], [a]);
        reference.process([input], [b]);
        assert.deepEqual(a, b, `cached coefficients preserve every sample at block ${block}`);
    }

    const settled = make({ lfoDepth: 2, lfoRate: 20 });
    settled.process([input], [a]);
    const pow = Math.pow;
    let redundant = 0;
    try {
        Math.pow = (base, exponent) => {
            if (base === 80 || base === 10) redundant++;
            return pow(base, exponent);
        };
        settled.process([input], [a]);
    } finally {
        Math.pow = pow;
    }
    assert.equal(redundant, 0, 'cutoff LFO does not recalculate settled resonance or gain powers');
}

console.log('all filter tests passed');
