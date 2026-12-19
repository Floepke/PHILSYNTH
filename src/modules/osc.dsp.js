// Polyphonic oscillator DSP kernel (see src/dsp/kernel.js). Runs on the audio thread.
// Plays MODMIDI notes (see src/modmidi.js): each voice belongs to one note id and has its own
// float pitch and velocity. noteMod changes them while the note sounds; the voice glides to the
// new values (one-pole smoothing per block + a linear ramp inside the block), so no clicks.
import { WAVES, shape, isNoise, noiseSample, noiseState, xorshift, samplerNoiseState, samplerNoiseRate, samplerNoiseSample } from './oscshape.js';
import { Kernel } from '../dsp/kernel.js';
import { ATTACK_KMAX, FALL_KMAX, CURVE_EPS, curveK } from './adsrcurve.js';

const MAX_VOICES = 32;
const SMOOTH_S = 0.006;

// One envelope stage for this block (see adsrcurve.js): progress step per sample, curve k, the
// per-sample factor of e^(-k u) and the normalisation 1 / (1 - e^(-k)). k = 0: linear, no exp.
function stage(seconds, amount, kmax) {
    const inc = 1 / (Math.max(seconds, 0.001) * sampleRate);
    const k = curveK(amount, kmax);
    if (Math.abs(k) < CURVE_EPS) return { inc, k: 0, m: 1, norm: 1 };
    return { inc, k, m: Math.exp(-k * inc), norm: 1 / (1 - Math.exp(-k)) };
}

// Start phase of a note (MODMIDI phase, 0..1 of the waveform cycle): wrapped into [0, 1); missing or
// invalid -> 0 (every note starts at the beginning of the cycle, as before phase existed).
export const startPhase = (phase) => (Number.isFinite(phase) ? phase - Math.floor(phase) : 0);

export default class OscKernel extends Kernel {
    // seed: noise generator start (random by default, so every OSC / Patch instance has its own noise)
    constructor({ seed } = {}) {
        super();
        this.rng = (seed ?? Math.random() * 2 ** 32) >>> 0 || 0x9e3779b9; // xorshift32, shared by the voices
        this.poly = 8;
        this.p = { wave: WAVES.SAW, attack: 0.01, decay: 0.2, sustain: 0.7, release: 0.4, gain: 0.5, duty: 50,
            atkCurve: 0, decCurve: 0, relCurve: 0, modulation: 0, frequencyModulation: 0 };
        this.duty = 0.5; // smoothed duty (0..1), ramps per block so LFO modulation doesn't zipper
        this.pm = 0;
        this.fm = 0;
        this.clock = 0;
        this.voices = Array.from({ length: MAX_VOICES }, () => ({
            stage: 0, // 0 idle, 1 attack, 2 decay, 3 sustain, 4 release
            id: 0, phase: 0, inc: 0, level: 0, age: 0,
            u: 0, e: 1, l0: 0, // stage progress 0..1, e^(-k u) of the stage curve, level where the release started
            pitch: 0, vel: 0, // current (smoothed) values
            pitchT: 0, velT: 0, // targets from noteOn / noteMod
            noise: noiseState(),
            samplerNoise: samplerNoiseState(),
        }));
    }

    param(id, value) {
        if (id === 'polyphony') {
            this.poly = Math.max(1, Math.min(MAX_VOICES, value | 0));
            for (let i = this.poly; i < MAX_VOICES; i++) this.voices[i].stage = 0;
        } else this.p[id] = value;
    }

    message(m) {
        if (m.type === 'param') this.param(m.id, m.value);
        else if (m.type === 'noteOn') this.noteOn(m.id, m.pitch, m.velocity, m.phase);
        else if (m.type === 'noteMod') for (const [id, pitch, vel] of m.notes) this.noteMod(id, pitch, vel);
        else if (m.type === 'noteOff') this.noteOff(m.id);
        else if (m.type === 'allOff') this.voices.forEach((v) => (v.stage = 0));
    }

    panic() { for (const v of this.voices) { v.stage = 0; v.level = 0; } }

    voiceOf(id) {
        for (let i = 0; i < this.poly; i++) if (this.voices[i].stage && this.voices[i].id === id) return this.voices[i];
        return null;
    }

    hasNote(id) { return this.voiceOf(id) !== null; }

    noteOn(id, pitch, velocity, phase) {
        let idle = true;
        for (let i = 0; i < this.poly; i++) if (this.voices[i].stage) { idle = false; break; }
        if (idle) { this.pm = this.p.modulation / 100; this.fm = this.p.frequencyModulation; }
        // retrigger the same note, else a free voice, else steal the oldest
        let v = this.voiceOf(id);
        if (!v) for (let i = 0; i < this.poly; i++) if (!this.voices[i].stage) { v = this.voices[i]; break; }
        if (!v) {
            v = this.voices[0];
            for (let i = 1; i < this.poly; i++) if (this.voices[i].age < v.age) v = this.voices[i];
        }
        v.id = id;
        v.pitch = v.pitchT = pitch; // a new note starts directly at its values, no glide
        v.vel = v.velT = velocity;
        v.inc = this.incOf(pitch);
        v.phase = startPhase(phase);
        v.level = 0;
        v.u = 0;
        v.e = 1;
        v.noise = noiseState();
        v.samplerNoise = samplerNoiseState();
        v.stage = 1;
        v.age = ++this.clock;
    }

    incOf(pitch) {
        return Math.min(0.45, (440 * Math.pow(2, (pitch - 69) / 12)) / sampleRate);
    }

    noteMod(id, pitch, velocity) {
        const v = this.voiceOf(id);
        if (v) { v.pitchT = pitch; v.velT = velocity; }
    }

    noteOff(id) {
        const v = this.voiceOf(id);
        if (v && v.stage !== 4) {
            v.stage = v.level > 0 ? 4 : 0;
            v.l0 = v.level;
            v.u = 0;
            v.e = 1;
        }
    }

    process(inputs, outputs) {
        const out = outputs[0];
        const n = out[0].length;
        const buf = out[0];
        buf.fill(0);
        const p = this.p;
        const sus = p.sustain;
        const A = stage(p.attack, p.atkCurve, ATTACK_KMAX);
        const D = stage(p.decay, p.decCurve, FALL_KMAX);
        const R = stage(p.release, p.relCurve, FALL_KMAX);
        const wave = p.wave | 0;
        const noise = isNoise(wave);
        const sampler = wave === WAVES.SAMPLER_NOISE;
        const k = 1 - Math.exp(-n / (SMOOTH_S * sampleRate)); // per-block smoothing coefficient
        const left = inputs[0]?.[0], right = inputs[0]?.[1] ?? left;
        let idle = true;
        for (let vi = 0; vi < this.poly; vi++) if (this.voices[vi].stage) { idle = false; break; }
        let pm0 = this.pm, fm0 = this.fm;
        const pmTarget = p.modulation / 100, fmTarget = p.frequencyModulation;
        this.pm = idle || Math.abs(pmTarget - pm0) < 1e-6 ? pmTarget : pm0 + (pmTarget - pm0) * k;
        this.fm = idle || Math.abs(fmTarget - fm0) < 1e-6 ? fmTarget : fm0 + (fmTarget - fm0) * k;
        if (idle) { pm0 = this.pm; fm0 = this.fm; }
        const unmodulated = !left || (pm0 === 0 && fm0 === 0 && this.pm === 0 && this.fm === 0);
        const dutyT = Math.min(1, Math.max(0, (p.duty ?? 50) / 100));
        const duty0 = this.duty;
        this.duty = Math.abs(dutyT - duty0) < 1e-5 ? dutyT : duty0 + (dutyT - duty0) * k;
        const dutyStep = (this.duty - duty0) / n;

        let active = 0;
        for (let vi = 0; vi < this.poly; vi++) {
            const v = this.voices[vi];
            if (!v.stage) continue;
            active++;
            // glide pitch/velocity toward their targets, ramping linearly through this block
            let incStep = 0;
            let rate = sampler ? samplerNoiseRate(v.pitch, sampleRate) : 0;
            let rateStep = 0;
            let vel = v.vel;
            let velStep = 0;
            if (v.pitch !== v.pitchT) {
                v.pitch = Math.abs(v.pitchT - v.pitch) < 1e-5 ? v.pitchT : v.pitch + (v.pitchT - v.pitch) * k;
                incStep = (this.incOf(v.pitch) - v.inc) / n;
                if (sampler) rateStep = (samplerNoiseRate(v.pitch, sampleRate) - rate) / n;
            }
            if (v.vel !== v.velT) {
                v.vel = Math.abs(v.velT - v.vel) < 1e-6 ? v.velT : v.vel + (v.velT - v.vel) * k;
                velStep = (v.vel - vel) / n;
            }
            // e^(-k u) again from u each block (the curve or the stage time may have changed)
            const st = v.stage === 1 ? A : v.stage === 2 ? D : v.stage === 4 ? R : null;
            if (st) v.e = st.k ? Math.exp(-st.k * v.u) : 1;
            for (let i = 0; i < n; i++) {
                switch (v.stage) {
                    case 1:
                        v.u += A.inc;
                        if (v.u >= 1) { v.level = 1; v.stage = 2; v.u = 0; v.e = 1; }
                        else { v.e *= A.m; v.level = A.k ? (1 - v.e) * A.norm : v.u; }
                        break;
                    case 2:
                        v.u += D.inc;
                        if (v.u >= 1) { v.level = sus; v.stage = 3; }
                        else { v.e *= D.m; v.level = 1 + (sus - 1) * (D.k ? (1 - v.e) * D.norm : v.u); }
                        break;
                    case 3: v.level = sus; break;
                    case 4:
                        v.u += R.inc;
                        if (v.u >= 1) { v.level = 0; v.stage = 0; }
                        else { v.e *= R.m; v.level = v.l0 * (1 - (R.k ? (1 - v.e) * R.norm : v.u)); }
                        break;
                }
                if (!v.stage) break;
                v.inc += incStep;
                vel += velStep;
                let y;
                if (sampler) {
                    if (!v.samplerNoise.rng) this.rng = xorshift(this.rng);
                    rate += rateStep;
                    y = samplerNoiseSample(rate, v.samplerNoise, this.rng);
                } else if (noise) {
                    this.rng = xorshift(this.rng);
                    y = noiseSample(wave, (this.rng / 4294967296) * 2 - 1, v.noise);
                } else if (unmodulated) {
                    y = shape(wave, v.phase, duty0 + dutyStep * i, Math.min(0.45, Math.abs(v.inc)));
                    v.phase += v.inc;
                    if (v.phase >= 1) v.phase -= 1;
                } else {
                    const mod = left ? (left[i] + right[i]) * 0.5 : 0;
                    const u = (i + 1) / n;
                    const pm = pm0 + (this.pm - pm0) * u;
                    const fm = fm0 + (this.fm - fm0) * u;
                    let phase = v.phase + mod * pm;
                    if (phase >= 1 || phase < 0) phase -= Math.floor(phase);
                    const step = v.inc + mod * fm / sampleRate;
                    y = shape(wave, phase, duty0 + dutyStep * i, Math.min(0.45, Math.abs(step)));
                    v.phase += step;
                    if (v.phase >= 1 || v.phase < 0) v.phase -= Math.floor(v.phase);
                }
                buf[i] += y * v.level * vel;
                if (noise) {
                    v.phase += v.inc;
                    if (v.phase >= 1) v.phase -= 1;
                }
            }
        }

        const g = p.gain * 0.5;
        for (let i = 0; i < n; i++) buf[i] *= g;
        for (let c = 1; c < out.length; c++) out[c].set(buf);
        return active > 0;
    }
}

OscKernel.shape = shape; // for tests
