// SAMPLER: one sample spread over the whole MIDI range (root key C4 = MIDI 60 plays it at its
// original speed and pitch; every semitone up plays it 2^(1/12) faster). Transpose and Finetune
// tune the sample to the notes; the ADSR shapes each note. Selection Start / Selection Length set
// the playback region (also what the sample editor below the controllers shows selected, and what
// Backspace cuts out of the sample); Playhead Mode plays it Forward, Reverse, Ping Pong
// (starting forward or reversed), or
// loops it (Forward Loop / Reverse Loop).
// Load Sample (below the controllers) reads WAV and anything the browser decodes; the
// audio is kept in the sample pool (src/samples.js) and saved with the project.
import { linkDecayRelease } from './envlink.js';
import { INTERP_NAMES } from './interp.js';
import { createSampleView } from './sampleview.js';
import { createAdsrView } from './adsrview.js';
import { curveParams } from './adsrcurve.js';
import { PLAY_MODES } from './sampler.dsp.js';
import { getSample, onSample } from '../samples.js';

const percent = (v) => `${v.toFixed(2)} %`;
const signed = (v, unit) => `${v > 0 ? '+' : ''}${+v.toFixed(2)} ${unit}`;

export const sampleState = (s) => ({ sampleId: typeof s?.sampleId === 'string' ? s.sampleId : null, name: String(s?.name ?? '') });

// Keeps a kernel fed with the sample its state names (also when the sample reaches the pool later).
export function sampleFeeder(send) {
    let id = null;
    let unsub = null;
    const push = () => {
        unsub?.();
        unsub = null;
        const s = getSample(id);
        send(s);
        if (!s && id) unsub = onSample((got) => { if (got === id) push(); });
    };
    return {
        set(newId, force = false) { if (force || newId !== id) { id = newId; push(); } },
        destroy() { unsub?.(); unsub = null; },
    };
}

// MODMIDI note messages for a poly kernel (as osc.js: noteMod updates of one tick go in one message)
export function noteMessages(send, dsp) {
    let mods = null;
    const flushMods = () => {
        if (!mods) return;
        send({ type: 'noteMod', notes: [...mods.values()] });
        mods = null;
    };
    const stopClock = dsp.clockBatch ? dsp.onClock(flushMods) : null;
    return {
        noteOn: (id, pitch, velocity, phase = 0) => { flushMods(); send({ type: 'noteOn', id, pitch, velocity, phase }); },
        noteMod(id, pitch, velocity) {
            if (!mods) {
                mods = new Map();
                if (!stopClock) queueMicrotask(flushMods);
            }
            mods.set(id, [id, pitch, velocity]);
        },
        noteOff: (id) => { flushMods(); send({ type: 'noteOff', id }); },
        allOff: () => { mods = null; send({ type: 'allOff' }); },
        destroyNotes() { stopClock?.(); mods = null; },
    };
}

export default {
    type: 'SAMPLER',
    color: '#e3736b',
    label: 'Sampler (one sample)',
    acceptsMidi: true,
    hasInput: false,
    hasOutput: true,
    params: [
        { id: 'polyphony', controllerGroup: 0, label: 'Polyphony', min: 1, max: 32, default: 8, step: 1 },
        { id: 'selStart', controllerGroup: 10, label: 'Selection Start', min: 0, max: 100, default: 0, format: percent },
        { id: 'selLength', controllerGroup: 10, label: 'Selection Length', min: 0, max: 100, default: 100, format: percent },
        { id: 'playMode', controllerGroup: 10, label: 'Playhead Mode', min: 0, max: PLAY_MODES.length - 1, default: 0, step: 1, options: PLAY_MODES },
        { id: 'transpose', controllerGroup: 3, label: 'Transpose', min: -48, max: 48, default: 0, step: 1, format: (v) => signed(v, 'st') },
        { id: 'finetune', controllerGroup: 3, label: 'Finetune', min: -100, max: 100, default: 0, step: 1, format: (v) => signed(v, 'cent') },
        { id: 'interpolation', controllerGroup: 13, label: 'Interpolation', min: 0, max: 2, default: 2, step: 1, options: INTERP_NAMES },
        { id: 'attack', label: 'Attack (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.002, step: 0.001 },
        { id: 'decay', label: 'Decay (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.2, step: 0.001 },
        { id: 'sustain', label: 'Sustain', controllerGroup: 1, min: 0, max: 1, default: 1, step: 0.01 },
        { id: 'release', label: 'Release (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.3, step: 0.001 },
        { id: 'gain', controllerGroup: 6, label: 'Gain', min: 0, max: 1, default: 0.5, step: 0.01 },
        ...curveParams(),
    ],
    linked: linkDecayRelease,
    defaultState: () => sampleState(null),
    normalizeState: sampleState,
    view(entry, api) {
        const sample = createSampleView(entry, api);
        const adsr = createAdsrView({ color: api.color, values: entry.values, params: entry.def.params, ...api });
        const el = document.createElement('div');
        el.append(sample.el, adsr.el);
        return { el, refresh(v) { sample.refresh(v); adsr.refresh(v); } };
    },
    create(_ctx, _def, host) {
        const node = host.dsp.create('sampler'); // DSP: sampler.dsp.js
        const send = (m) => node.send(m);
        const feed = host.dsp.controlOnly ? null : sampleFeeder((s) => send({ type: 'sample', rate: s?.rate ?? 0, channels: s?.channels ?? null }));
        const midi = noteMessages(send, host.dsp);
        return {
            node,
            input: null,
            setParam: (id, value) => send({ type: 'param', id, value }),
            setState: (st) => feed?.set(st?.sampleId ?? null),
            ...midi,
            destroy: () => { midi.destroyNotes(); feed?.destroy(); node.destroy(); },
        };
    },
};
