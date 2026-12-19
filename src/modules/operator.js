import { pctNum } from '../params.js';
import { createAdsrView } from './adsrview.js';
import { curveParams } from './adsrcurve.js';
import { linkDecayRelease } from './envlink.js';

export default {
    type: 'OPERATOR',
    label: 'Operator (FM / phase modulation)',
    color: '#b572c9',
    acceptsMidi: true,
    hasInput: true,
    hasOutput: true,
    params: [
        { id: 'modulation', controllerGroup: 8, label: 'Modulation Amount', min: 0, max: 1000, default: 100, step: 0.01, format: (v) => `${pctNum(v)} %` },
        { id: 'feedback', controllerGroup: 8, label: 'Feedback', min: 0, max: 100, default: 0, step: 0.01, format: (v) => `${pctNum(v)} %` },
        { id: 'attack', label: 'Attack (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.001, step: 0.001 },
        { id: 'decay', label: 'Decay (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.001, step: 0.001 },
        { id: 'sustain', label: 'Sustain', controllerGroup: 1, min: 0, max: 1, default: 1, step: 0.01 },
        { id: 'release', label: 'Release (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.001, step: 0.001 },
        ...curveParams(100),
        { id: 'velocity', controllerGroup: 12, label: 'Velocity Sensitivity', min: 0, max: 100, default: 100, step: 0.01, format: (v) => `${pctNum(v)} %` },
        { id: 'gain', controllerGroup: 6, label: 'Level', min: 0, max: 1, default: 0.5, step: 0.01 },
        { id: 'frequencyModulation', controllerGroup: 8, label: 'Frequency Modulation by Input', min: 0, max: 20000, default: 0, step: 0.01, wheelStep: 1, format: (v) => `${pctNum(v)} Hz` },
    ],
    linked: linkDecayRelease,
    view(entry, api) {
        return createAdsrView({ color: api.color, values: entry.values, params: entry.def.params, ...api });
    },
    create(_ctx, _def, host) {
        const node = host.dsp.create('operator');
        let mods = null;
        const flush = () => {
            if (!mods) return;
            node.send({ type: 'noteMod', notes: [...mods.values()] });
            mods = null;
        };
        const stopClock = host.dsp.clockBatch ? host.dsp.onClock(flush) : null;
        return {
            node, input: node,
            setParam: (id, value) => node.param(id, value),
            noteOn(id, pitch, velocity, phase = 0) { flush(); node.send({ type: 'noteOn', id, pitch, velocity, phase }); },
            noteMod(id, pitch, velocity) {
                if (!mods) {
                    mods = new Map();
                    if (!stopClock) queueMicrotask(flush);
                }
                mods.set(id, [id, pitch, velocity]);
            },
            noteOff(id) { flush(); node.send({ type: 'noteOff', id }); },
            allOff() { mods = null; node.send({ type: 'allOff' }); },
            destroy() { stopClock?.(); mods = null; node.destroy(); },
        };
    },
};
