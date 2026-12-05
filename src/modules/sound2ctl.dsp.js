// SOUND2CTL kernel: audio voltage -> controller value (0..1, the graph maps it onto Out Min..Out Max).
// The graph applies controllers once per render quantum (128 samples, ~375 Hz at 48 kHz).
//   rate (Audio Rate, Hz): how often a new target is sampled from the input. A phase accumulator
//     ticks per sample; the target is the (stereo-averaged, clamped) sample at the last tick inside
//     the block. At the maximum every sample ticks, so it is the block's last sample, as before.
import { Kernel } from '../dsp/kernel.js';

export const RATE_MAX = 48000;
const BLOCK = 128;

export default class Sound2CtlKernel extends Kernel {
    static modulator = true;
    static audioInput = true;

    constructor() {
        super();
        this.value = 0.5;
        this.rate = RATE_MAX;
        this.phase = 1; // the first sample takes a target right away
    }

    param(id, v) {
        if (id === 'rate') this.rate = Math.max(1e-3, +v || 0);
    }

    process(inputs) {
        const [left, right = left] = inputs[0];
        const inc = this.rate / sampleRate;
        let at = -1; // index of the last tick in this block
        let phase = this.phase;
        for (let i = 0; i < BLOCK; i++) {
            if (phase >= 1) { phase -= Math.floor(phase); at = i; }
            phase += inc;
        }
        this.phase = phase;
        if (at >= 0) {
            const voltage = left?.length ? 0.5 * (left[at] + right[at]) : 0;
            this.value = (Math.max(-1, Math.min(1, voltage)) + 1) * 0.5;
        }
        return false; // control output only; never pass sound to the destination
    }
}
