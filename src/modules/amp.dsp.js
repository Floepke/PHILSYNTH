// AMP kernel: optional input rectification, smoothed gain, balance panning and output DC offset.
import { Kernel } from '../dsp/kernel.js';

const SMOOTH_S = 0.005; // avoids zipper noise and clicks when sliders move

// balance law: center leaves both channels untouched, panning fades the other side out
export const panGains = (pan) => [Math.min(1, 1 - pan), Math.min(1, 1 + pan)];

export default class AmpKernel extends Kernel {
    constructor() {
        super();
        this.amp = 1;
        this.fine = 1;
        this.multiply = 1;
        this.dcOffset = 0;
        this.dc = 0;
        this.inverse = 0;
        this.absoluteVoltage = 0;
        this.pan = 0;
        this.t = [1, 1]; // target L/R gains
        this.g = [1, 1]; // smoothed
        this.started = false; // the first sound (after load / panic) starts at the target: no glide from 1
        this.k = 1 - Math.exp(-1 / (SMOOTH_S * sampleRate));
    }

    panic() { this.started = false; }

    get dormant() { return this.dcOffset === 0 && (!this.started || this.dc === 0); }

    param(id, v) {
        if (id === 'amp' || id === 'inverse' || id === 'pan' || id === 'fine' || id === 'multiply' || id === 'dcOffset' || id === 'absoluteVoltage') this[id] = v;
        else return;
        const a = this.amp * this.multiply * this.fine * (this.inverse >= 0.5 ? -1 : 1);
        const [l, r] = panGains(this.pan);
        this.t = [a * l, a * r];
    }

    process(inputs, outputs) {
        const i = inputs[0];
        const o = outputs[0];
        const live = i && i.length;
        if (!live && this.dormant) return false;
        if (!this.started) { this.g = [...this.t]; this.dc = this.dcOffset; this.started = true; }
        const k = this.k;
        const absolute = this.absoluteVoltage >= 0.5;
        for (let c = 0; c < 2; c++) {
            const src = live ? (i[c] ?? i[0]) : null; // mono is upmixed
            const dst = o[c];
            const t = this.t[c];
            let g = this.g[c];
            let dc = this.dc;
            if (src && g === t && dc === 0 && this.dcOffset === 0) {
                if (absolute) for (let s = 0; s < dst.length; s++) dst[s] = Math.abs(src[s]) * g;
                else for (let s = 0; s < dst.length; s++) dst[s] = src[s] * g;
            }
            else {
                for (let s = 0; s < dst.length; s++) {
                    g += (t - g) * k;
                    dc += (this.dcOffset - dc) * k;
                    dst[s] = (src ? (absolute ? Math.abs(src[s]) : src[s]) * g : 0) + dc;
                }
            }
            this.g[c] = Math.abs(g - t) < 1e-6 ? t : g;
            if (c === 1) this.dc = Math.abs(dc - this.dcOffset) < 1e-6 ? this.dcOffset : dc;
        }
        return true;
    }
}
