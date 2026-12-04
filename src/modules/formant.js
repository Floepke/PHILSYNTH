import { pctNum } from '../params.js';
import { defaultVowels, formantState } from './formantmap.js';
import { createFormantView } from './formantview.js';

const percent = (v) => `${pctNum(v * 100)} %`;
const db = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;

export default {
    type: 'FORMANT',
    color: '#cf79a8',
    label: 'Formant (vowel morph)',
    acceptsMidi: false,
    hasInput: true,
    hasOutput: true,
    params: [
        { id: 'x', label: 'X', min: -1, max: 1, default: 0, step: 0.0001, format: percent },
        { id: 'y', label: 'Y', min: -1, max: 1, default: 0, step: 0.0001, format: percent },
        { id: 'focus', label: 'Focus', min: 1, max: 8, default: 4, step: 0.01 },
        { id: 'character', label: 'Character', min: 0, max: 1, default: 0.35, step: 0.0001, format: percent },
        { id: 'shift', label: 'Formant shift', min: -12, max: 12, default: 0, step: 0.01, format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} st` },
        { id: 'bandwidth', label: 'Bandwidth', min: 0.4, max: 3, default: 1, step: 0.01, format: (v) => `${v.toFixed(2)} x` },
        { id: 'drive', label: 'Drive', min: 0, max: 24, default: 0, step: 0.1, format: db },
        { id: 'glide', label: 'Glide', min: 0, max: 1000, default: 30, step: 1, format: (v) => `${v} ms` },
        { id: 'mix', label: 'Dry/Wet', min: 0, max: 1, default: 1, step: 0.0001, format: percent },
        { id: 'level', label: 'Output level', min: -24, max: 12, default: 0, step: 0.1, format: db },
    ],
    defaultState: defaultVowels,
    normalizeState: formantState,
    viewAboveControllers: true,
    view: createFormantView,
    create(_ctx, _def, host) {
        const node = host.dsp.create('formant');
        return {
            node, input: node,
            setParam: (id, value) => node.param(id, value),
            setState: (state) => node.send({ type: 'vowels', state }),
            destroy: () => node.destroy(),
        };
    },
};
