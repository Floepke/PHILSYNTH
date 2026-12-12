// WAVESHAPER: remaps the incoming voltage (x) to an outgoing voltage (y) along a curve you
// draw in the panel (see src/curveeditor.js). The diagonal from (0,0) to (1,1) changes nothing.
//   Range: Symmetric — the graph is 0..max input, mirrored for the negative half of the wave
//          (odd harmonics, the classic shaper); Full — the graph spans -max..+max, so the two
//          halves can be shaped differently (adds even harmonics; DC is filtered out).
//   Drive: input gain before the curve (pushes more of the wave into the top of the graph).
// The curve is module state (saved with the project), not a controller.
import { pctNum } from '../params.js';
import { defaultCurve, normalizeCurve } from '../curve.js';
import { createCurveEditor } from '../curveeditor.js';

const db = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;

export default {
    type: 'WAVESHAPER',
    color: '#9ba022',
    label: 'Waveshaper (curve)',
    acceptsMidi: false,
    hasInput: true,
    hasOutput: true,
    params: [
        { id: 'range', controllerGroup: 5, label: 'Range', min: 0, max: 1, default: 0, step: 1, options: ['Symmetric', 'Full −/+'] },
        { id: 'drive', controllerGroup: 5, label: 'Drive', min: -12, max: 36, default: 0, step: 0.1, format: db },
        { id: 'oversample', controllerGroup: 13, label: 'Oversample', min: 0, max: 2, default: 1, step: 1, options: ['Off', '2×', '4×'] },
        { id: 'mix', controllerGroup: 15, label: 'Dry/Wet', min: 0, max: 100, default: 100, step: 0.01, format: (v) => `${pctNum(v)} % wet` },
        { id: 'level', controllerGroup: 6, label: 'Output level', min: 0, max: 2, default: 1, step: 0.01, format: (v) => `${v.toFixed(2)} ×` },
    ],
    defaultState: defaultCurve,
    normalizeState: normalizeCurve,
    // panel editor (src/main.js): api.setState(curve) stores the curve; refresh() follows controllers
    editor(entry, api) {
        let range = entry.values.range;
        const voltage = (v) => `${v > 0 ? '+' : ''}${v.toFixed(3)}`;
        const valueAt = (v) => range >= 0.5 ? v * 2 - 1 : v;
        const labels = () => {
            const ticks = range >= 0.5 ? ['−1', '−0.5', '0', '+0.5', '+1'] : ['0', '0.25', '0.5', '0.75', '1'];
            return { x0: '', x1: 'Input →', y1: 'Output ↑', xTicks: ticks, yTicks: ticks };
        };
        const ed = createCurveEditor({
            curve: entry.state, color: api.color, labels: labels(), mapping: true,
            formatX: (x) => `in ${voltage(valueAt(x))}`, formatY: (y) => `out ${voltage(valueAt(y))}`,
            onChange: (c) => api.setState(c), beginEdit: api.beginEdit, endEdit: api.endEdit,
        });
        const hint = document.createElement('p');
        hint.className = 'hint';
        const explain = () => {
            hint.textContent = `Input → horizontally; output ↑ vertically. Normalized audio voltage (1 = max, not physical volts). Hover to trace the mapping after Drive, before DC filtering, Dry/Wet and Output level. ${
                range >= 0.5
                    ? 'Full −/+: both axes span −1…+1; zero is at the center. Each half is independent.'
                    : 'Symmetric: both axes span 0…1. Negative input uses the same curve with negative output: +0.5 → +0.8 also means −0.5 → −0.8.'
            }`;
        };
        explain();
        ed.el.append(hint);
        return {
            el: ed.el,
            refresh(values) {
                if (values.range !== range) { range = values.range; ed.setLabels(labels()); explain(); }
            },
        };
    },
    create(_ctx, _def, host) {
        const node = host.dsp.create('waveshaper'); // DSP: waveshaper.dsp.js
        return {
            node,
            input: node,
            setParam: (id, v) => node.param(id, v),
            setState: (curve) => node.send({ type: 'curve', curve }),
            destroy: () => node.destroy(),
        };
    },
};
