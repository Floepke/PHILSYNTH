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
        { id: 'x', controllerGroup: 10, label: 'X', min: -1, max: 1, default: 0, step: 0.0001, format: percent },
        { id: 'y', controllerGroup: 10, label: 'Y', min: -1, max: 1, default: 0, step: 0.0001, format: percent },
        { id: 'focus', controllerGroup: 7, label: 'Focus', min: 1, max: 8, default: 4, step: 0.01 },
        { id: 'character', controllerGroup: 7, label: 'Character', min: 0, max: 1, default: 0.35, step: 0.0001, format: percent },
        { id: 'shift', controllerGroup: 7, label: 'Formant shift', min: -12, max: 12, default: 0, step: 0.01, format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} st` },
        { id: 'bandwidth', controllerGroup: 7, label: 'Bandwidth', min: 0.4, max: 3, default: 1, step: 0.01, format: (v) => `${v.toFixed(2)} x` },
        { id: 'drive', controllerGroup: 5, label: 'Drive', min: 0, max: 24, default: 0, step: 0.1, format: db },
        { id: 'glide', controllerGroup: 9, label: 'Glide', min: 0, max: 1000, default: 30, step: 1, format: (v) => `${v} ms` },
        { id: 'mix', controllerGroup: 15, label: 'Dry/Wet', min: 0, max: 1, default: 1, step: 0.0001, format: percent },
        { id: 'level', controllerGroup: 6, label: 'Output level', min: -24, max: 12, default: 0, step: 0.1, format: db },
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
