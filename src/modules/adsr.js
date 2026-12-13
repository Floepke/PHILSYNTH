// ADSR: an envelope that modulates one controller of every module it is cabled to (control
// cable, like the LFO). It is triggered by notes: select it and play, send a clip to it, or
// cable a MULTIMIDI into it (Shift+drag), e.g. MULTIMIDI -> OSC and MULTIMIDI -> ADSR -> OSC
// controller, so every note also sweeps a controller of the synth.
//   Trigger: Every note restarts the attack (from the current level, no jump); Legato only
//   when no other note is held. Release starts when the last held note ends.
//   Attack/Decay/Release Curve: the stage shapes, the same as the OSC envelope (adsrcurve.js).
//   Velocity Sense: On = the note velocity sets the envelope peak; Off = every note peaks at full.
//   Out Controller / Out Min / Out Max: see modtarget.js (the envelope runs Out Min -> Out Max).
// The panel shows the ADSR editor of the OSC (adsrview.js).
import { modulatorParams, outParams, pct } from './modtarget.js';
import { linkDecayRelease } from './envlink.js';
import { curveParams } from './adsrcurve.js';
import { createAdsrView } from './adsrview.js';

const secs = (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);

export default {
    type: 'ADSR',
    color: '#d871a1',
    label: 'ADSR (envelope modulator)',
    acceptsMidi: true, // notes trigger the envelope
    hasInput: false,
    hasOutput: true,
    modulator: true,
    params: [
        { id: 'trigger', controllerGroup: 1, label: 'Trigger', min: 0, max: 1, default: 0, step: 1, options: ['Every note', 'Legato'] },
        { id: 'attack', label: 'Attack', controllerGroup: 1, min: 0.001, max: 10, default: 0.01, scale: 'log', format: secs },
        { id: 'decay', label: 'Decay', controllerGroup: 1, min: 0.001, max: 10, default: 0.3, scale: 'log', format: secs },
        { id: 'sustain', label: 'Sustain', controllerGroup: 1, min: 0, max: 100, default: 50, step: 0.01, format: pct },
        { id: 'release', label: 'Release', controllerGroup: 1, min: 0.001, max: 20, default: 0.5, scale: 'log', format: secs },
        ...curveParams(),
        { id: 'velocity', controllerGroup: 12, label: 'Velocity Sense', min: 0, max: 1, default: 0, step: 1, options: ['Off', 'On'] },
        ...outParams(),
    ],
    linked: linkDecayRelease, // Sustain at 0: Decay and Release (and their Curves) move together
    view(entry, api) {
        const v = createAdsrView({ color: api.color, values: entry.values, params: entry.def.params, ...api });
        v.el.classList.add('adsr-solo');
        return v;
    },
    create(_ctx, def, host) {
        // DSP: adsr.dsp.js (held notes, legato and velocity are handled there too)
        const node = host.dsp.create('adsr');
        const send = (m) => node.send(m);
        const inst = {
            node,
            input: null,
            getTargets: () => [], // set by the patch: modules this ADSR is cabled to
            params: () => modulatorParams(inst, def),
            setParam: (id, v) => node.param(id, v),
            noteOn: (id, _pitch, velocity) => send({ type: 'noteOn', id, velocity }),
            noteMod() {},
            noteOff: (id) => send({ type: 'noteOff', id }),
            allOff: () => send({ type: 'allOff' }),
            destroy: () => node.destroy(),
        };
        return inst;
    },
};
