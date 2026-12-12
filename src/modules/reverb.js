// Stereo algorithmic reverb: pre-delay, seeded early reflections, diffusion and a 16-line
// feedback delay network with frequency-dependent decay. DSP lives in reverb.dsp.js.
import { pctNum } from '../params.js';
const pct = (v) => `${pctNum(v * 100)}%`;
const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
const secs = (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(v < 10 ? 2 : 1)} s`);

export default {
    type: 'REVERB',
    color: '#0db28f',
    label: 'Reverb',
    acceptsMidi: false,
    hasInput: true,
    hasOutput: true,
    params: [
        { id: 'size', controllerGroup: 10, label: 'Room size', min: 0, max: 1, default: 0.5, step: 0.0001, format: pct },
        { id: 'decay', controllerGroup: 9, label: 'Decay', min: 0.1, max: 30, default: 2.5, scale: 'log', format: secs },
        { id: 'predelay', controllerGroup: 9, label: 'Pre-delay', min: 0, max: 0.5, default: 0.02, step: 0.001, format: (v) => `${Math.round(v * 1000)} ms` },
        { id: 'early', controllerGroup: 10, label: 'Early reflections', min: 0, max: 1, default: 0.4, step: 0.0001, format: pct },
        { id: 'diffusion', controllerGroup: 10, label: 'Diffusion', min: 0, max: 1, default: 0.75, step: 0.0001, format: pct },
        { id: 'damp', controllerGroup: 7, label: 'Damp', min: 0, max: 1, default: 0.5, step: 0.0001, format: pct },
        { id: 'lowCut', controllerGroup: 7, label: 'Low cut', min: 20, max: 1000, default: 60, scale: 'log', format: hz },
        { id: 'highCut', controllerGroup: 7, label: 'High cut', min: 1000, max: 20000, default: 14000, scale: 'log', format: hz },
        { id: 'mod', controllerGroup: 8, label: 'Modulation', min: 0, max: 1, default: 0.3, step: 0.0001, format: pct },
        { id: 'seed', controllerGroup: 14, label: 'Seed', min: 1, max: 999, default: 1, step: 1, wheelStep: 1, wheelSingleStep: true, format: (v) => `#${Math.round(v)}` },
        { id: 'width', controllerGroup: 11, label: 'Stereo width', min: 0, max: 1, default: 1, step: 0.0001, format: pct },
        { id: 'freeze', controllerGroup: 0, label: 'Freeze', min: 0, max: 1, default: 0, step: 1, options: ['Off', 'On'] },
        { id: 'mix', controllerGroup: 15, label: 'Dry / wet', min: 0, max: 1, default: 0.3, step: 0.0001, format: pct },
        { id: 'level', controllerGroup: 6, label: 'Output level', min: 0, max: 2, default: 1, step: 0.01, format: (v) => `${v.toFixed(2)} ×` },
    ],
    create(_ctx, _def, host) {
        // Patch instances (Instances > 1) each get their own salt: same Seed, different room per instance
        const node = host.dsp.create('reverb', { salt: host.salt | 0 }); // DSP: reverb.dsp.js
        return {
            node,
            input: node,
            setParam: (id, value) => node.param(id, value),
            destroy: () => node.destroy(),
        };
    },
};
