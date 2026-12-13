// Multi-mode filter: SVF (LP/HP/BP/Notch/Peak/All-pass, 12-48 dB), EQ (bell, shelves),
// Moog-style ladder, comb (+/-) and vowel formant. Built-in LFO modulates the cutoff.
import { pctNum } from '../params.js';
import { createFilterView } from './filterview.js';
const TYPES = [
    'Low-pass', 'High-pass', 'Band-pass', 'Notch', 'Peak', 'All-pass',
    'Bell (EQ)', 'Low shelf', 'High shelf', 'Ladder LP 24dB', 'Comb +', 'Comb −', 'Formant',
];
const SLOPED = (v) => v.type <= 5;
const EQ = (v) => v.type >= 6 && v.type <= 8;
const FORMANT = 12;

const hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${v.toFixed(v < 100 ? 1 : 0)} Hz`);
const vowel = (v) => {
    const L = 'AEIOU';
    const i = Math.min(3, Math.floor(v));
    const f = v - i;
    if (f < 0.01) return L[i];
    if (f > 0.99) return L[i + 1];
    return `${L[i]}→${L[i + 1]} ${Math.round(f * 100)}%`;
};

export default {
    type: 'FILTER',
    color: '#996a03',
    label: 'Filter',
    acceptsMidi: false,
    hasInput: true,
    hasOutput: true,
    view: createFilterView,
    params: [
        { id: 'type', controllerGroup: 7, label: 'Type', min: 0, max: TYPES.length - 1, default: 0, step: 1, options: TYPES },
        { id: 'slope', controllerGroup: 7, label: 'Slope', min: 0, max: 3, default: 1, step: 1, options: ['12 dB/oct', '24 dB/oct', '36 dB/oct', '48 dB/oct'], visible: SLOPED },
        { id: 'cutoff', controllerGroup: 7, label: 'Cutoff', min: 20, max: 20000, default: 1000, scale: 'log', format: hz, visible: (v) => v.type !== FORMANT },
        { id: 'vowel', controllerGroup: 7, label: 'Vowel', min: 0, max: 4, default: 0, step: 0.01, format: vowel, visible: (v) => v.type === FORMANT },
        { id: 'resonance', controllerGroup: 7, label: 'Resonance', min: 0, max: 1, default: 0.1, step: 0.001 },
        { id: 'gain', controllerGroup: 7, label: 'EQ gain', min: -24, max: 24, default: 0, step: 0.1, format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`, visible: EQ },
        { id: 'drive', controllerGroup: 5, label: 'Drive', min: 0, max: 1, default: 0, step: 0.01 },
        { id: 'lfoShape', controllerGroup: 8, label: 'LFO shape', min: 0, max: 6, default: 0, step: 1, options: ['Sine', 'Triangle', 'Saw1', 'Square', 'Sample & hold', 'Random', 'Saw2'] },
        { id: 'lfoRate', controllerGroup: 8, label: 'LFO rate', min: 0.02, max: 20, default: 1, scale: 'log', format: (v) => `${v.toFixed(v < 1 ? 2 : 1)} Hz` },
        { id: 'lfoDepth', controllerGroup: 8, label: 'LFO depth', min: 0, max: 4, default: 0, step: 0.01, format: (v) => `${v.toFixed(2)} oct` },
        { id: 'mix', controllerGroup: 15, label: 'Dry / wet', min: 0, max: 1, default: 1, step: 0.0001, format: (v) => `${pctNum(v * 100)}%` },
        { id: 'level', controllerGroup: 6, label: 'Output level', min: 0, max: 2, default: 1, step: 0.01 },
    ],
    create(_ctx, _def, host) {
        const node = host.dsp.create('filter'); // DSP: filter.dsp.js
        return {
            node,
            input: node,
            setParam: (id, value) => node.param(id, value),
            destroy: () => node.destroy(),
        };
    },
};
