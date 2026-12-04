// Five parallel, peak-normalized TPT band-pass resonators. Twin: cpp/formant.h.
import { Kernel } from '../dsp/kernel.js';
import { newSvf, tickSvf } from '../dsp/svf.js';
import { defaultVowels, formantState, vowelWeights, vowelBands } from './formantmap.js';

export default class FormantKernel extends Kernel {
    constructor() {
        super();
        this.p = { x: 0, y: 0, focus: 4, character: 0.35, shift: 0, bandwidth: 1, drive: 0, glide: 30, mix: 1, level: 0 };
        this.points = defaultVowels().points;
        this.weights = new Float64Array(5);
        this.bands = new Float64Array(15);
        this.target = new Float64Array(15);
        this.coeff = new Float64Array(15);
        this.filters = Array.from({ length: 2 }, () => Array.from({ length: 5 }, newSvf));
        this.sDrive = 1;
        this.sMix = 1;
        this.sLevel = 1;
        this.ready = false;
        this.dirty = true;
        this.quiet = 0;
        this.smooth = 1 - Math.exp(-1 / (0.004 * sampleRate));
    }

    param(id, value) {
        this.p[id] = value;
        this.dirty = true;
    }

    message(m) {
        if (m.type === 'vowels') {
            this.points = formantState(m.state).points;
            this.dirty = true;
        } else super.message(m);
    }

    panic() {
        for (const channel of this.filters) for (const st of channel) st.ic1 = st.ic2 = 0;
        this.ready = false;
        this.quiet = 0;
    }

    process(inputs, outputs) {
        const input = inputs[0];
        const out = outputs[0];
        const silent = !input?.length;
        if (silent && !this.ready) return false;
        const p = this.p;
        const t = this.target;
        const c = this.coeff;
        if (this.dirty) {
            vowelWeights(this.points, p.x, p.y, p.focus, this.weights);
            vowelBands(this.weights, p.character, p.shift, p.bandwidth, this.bands);
            for (let b = 0; b < 5; b++) {
                const j = b * 3;
                const f = Math.max(20, Math.min(sampleRate * 0.45, this.bands[j]));
                t[j] = Math.tan(Math.PI * f / sampleRate);
                t[j + 1] = this.bands[j + 2] / this.bands[j];
                t[j + 2] = this.bands[j + 1];
            }
            this.dirty = false;
        }
        const drive = 10 ** (p.drive / 20);
        const level = 10 ** (p.level / 20);
        if (!this.ready) {
            c.set(t);
            this.sDrive = drive;
            this.sMix = p.mix;
            this.sLevel = level;
            this.ready = true;
        }
        const glide = 1 - Math.exp(-1 / (Math.max(0.004, p.glide / 1000) * sampleRate));
        const sm = this.smooth;
        for (let i = 0; i < out[0].length; i++) {
            for (let j = 0; j < 15; j++) c[j] += (t[j] - c[j]) * glide;
            this.sDrive += (drive - this.sDrive) * sm;
            this.sMix += (p.mix - this.sMix) * sm;
            this.sLevel += (level - this.sLevel) * sm;
            let peak = 0;
            for (let ch = 0; ch < 2; ch++) {
                const dry = silent ? 0 : (input[ch] ?? input[0])[i];
                // Drive 0 dB is clean. The nonlinear branch fades in instead of changing bypass tone.
                const amount = Math.min(1, (this.sDrive - 1) / 3);
                const x = dry + amount * (Math.tanh(dry * this.sDrive) - dry);
                let wet = 0;
                for (let b = 0; b < 5; b++) {
                    const j = b * 3;
                    const g = c[j], k = c[j + 1];
                    const a1 = 1 / (1 + g * (g + k));
                    const st = this.filters[ch][b];
                    tickSvf(st, x + 1e-24, a1, g * a1, g * g * a1);
                    wet += k * st.band * c[j + 2];
                    peak = Math.max(peak, Math.abs(st.ic1), Math.abs(st.ic2));
                }
                out[ch][i] = (dry + (wet * 2.5 - dry) * this.sMix) * this.sLevel;
            }
            this.quiet = silent && peak < 1e-7 ? this.quiet + 1 : 0;
        }
        if (silent && this.quiet >= 1024) {
            this.panic();
            out[0].fill(0);
            out[1].fill(0);
            return false;
        }
        return true;
    }
}
