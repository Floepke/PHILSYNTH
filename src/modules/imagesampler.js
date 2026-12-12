// IMAGE SAMPLER: a polyphonic synth that plays an image. A scanner (a line on the photo below the
// controllers) is read once per cycle of every note: the colours along it are the waveform, red
// mixed onto each speaker by its own + / − amount of every colour (DSP: cpp/imagesampler.h and imagesampler.dsp.js, maths:
// imagescan.js). Scanner Type picks the scanner; X / Y (the centre) are shared by every type but
// the Triangle (Length by Line and Propellor), the controllers of one type only (Rotation,
// Propellor Speed, Width / Height / Rotation of the Oval and Rectangle, the Triangle's corners
// X1 / Y1 … X3 / Y3) follow them and show for that type (fixed numbers, hidden when another type
// is chosen). Resolution: how many points along the scanner make the waveform (2..1024, the
// interpolation between them; few = coarse and jumpy). Then the colour amounts per speaker (Left, then Right) and the envelope.
// Load Image (or drop a picture on the photo): original pixels (up to 8192 px per side) saved with the
// project (sample pool, src/samples.js). Without a picture of its own (imageId null) the module
// plays the stock wavetable picture (imagestock.js; built in, not saved). ADSR with stage curves and the ADSR editor as OSC.
import { pctNum } from '../params.js';
import { linkDecayRelease } from './envlink.js';
import { curveParams } from './adsrcurve.js';
import { SCAN, SCAN_TYPES, TRI, TRI_DEFAULT, sized, RES_MIN, RES_MAX, RES_DEFAULT, resPoints } from './imagescan.js';
import { createImageView } from './imageview.js';
import { stockImageId } from './imagestock.js';
import { sampleFeeder, noteMessages } from './sampler.js';

const percent = (v) => `${pctNum(v)} %`;
const amountText = (v) => (Math.abs(v) < 0.005 ? 'Off' : `${v > 0 ? '+' : '−'}${pctNum(Math.abs(v))} %${v < 0 ? ' (inverted)' : ''}`);
// how much of each colour each speaker plays (+ as it is, − inverted); default red left, green
// on both, blue right
const colorParams = () => [
    { id: 'redLeft', controllerGroup: 15, label: 'Red ± Left', min: -100, max: 100, default: 100, step: 0.01, format: amountText },
    { id: 'greenLeft', controllerGroup: 15, label: 'Green ± Left', min: -100, max: 100, default: 50, step: 0.01, format: amountText },
    { id: 'blueLeft', controllerGroup: 15, label: 'Blue ± Left', min: -100, max: 100, default: 0, step: 0.01, format: amountText },
    { id: 'redRight', controllerGroup: 15, label: 'Red ± Right', min: -100, max: 100, default: 0, step: 0.01, format: amountText },
    { id: 'greenRight', controllerGroup: 15, label: 'Green ± Right', min: -100, max: 100, default: 50, step: 0.01, format: amountText },
    { id: 'blueRight', controllerGroup: 15, label: 'Blue ± Right', min: -100, max: 100, default: 100, step: 0.01, format: amountText },
];

export const imageState = (s) => ({ imageId: typeof s?.imageId === 'string' ? s.imageId : null, name: String(s?.name ?? '') });

export default {
    type: 'IMAGESAMPLER',
    color: '#46c9c9',
    label: 'Image Sampler (poly synth)',
    acceptsMidi: true,
    hasInput: false,
    hasOutput: true,
    params: [
        { id: 'polyphony', controllerGroup: 0, label: 'Polyphony', min: 1, max: 32, default: 8, step: 1 },
        { id: 'scanType', controllerGroup: 10, label: 'Scanner Type', min: 0, max: SCAN_TYPES.length - 1, default: 0, step: 1, options: SCAN_TYPES },
        { id: 'x', controllerGroup: 10, label: 'X', min: 0, max: 100, default: 50, step: 0.01, format: percent, visible: (v) => (v.scanType | 0) !== SCAN.TRIANGLE },
        { id: 'y', controllerGroup: 10, label: 'Y', min: 0, max: 100, default: 50, step: 0.01, format: percent, visible: (v) => (v.scanType | 0) !== SCAN.TRIANGLE },
        { id: 'length', controllerGroup: 10, label: 'Length', min: 0, max: 100, default: 100, step: 0.01, format: percent, visible: (v) => (v.scanType | 0) <= SCAN.PROPELLOR },
        // per scanner type (below the shared ones)
        { id: 'rotation', controllerGroup: 10, label: 'Rotation', min: -180, max: 180, default: 0, step: 0.1, format: (v) => `${+v.toFixed(1)}°`, visible: (v) => (v.scanType | 0) === SCAN.LINE },
        { id: 'speed', controllerGroup: 10, label: 'Propellor Speed', min: -20, max: 20, default: 0.5, step: 0.01, format: (v) => `${v > 0 ? '+' : ''}${+v.toFixed(2)} turns/s`, visible: (v) => (v.scanType | 0) === SCAN.PROPELLOR },
        // Oval and Rectangle
        { id: 'ovalWidth', controllerGroup: 10, label: 'Width', min: 0, max: 100, default: 60, step: 0.01, format: percent, visible: (v) => sized(v.scanType | 0) },
        { id: 'ovalHeight', controllerGroup: 10, label: 'Height', min: 0, max: 100, default: 60, step: 0.01, format: percent, visible: (v) => sized(v.scanType | 0) },
        { id: 'ovalRotation', controllerGroup: 10, label: 'Rotation', min: -180, max: 180, default: 0, step: 0.1, format: (v) => `${+v.toFixed(1)}°`, visible: (v) => sized(v.scanType | 0) },
        // Triangle corners
        ...TRI.map((id, i) => ({ id, label: `${i % 2 ? 'Y' : 'X'}${(i >> 1) + 1}`, controllerGroup: 10, min: 0, max: 100, default: TRI_DEFAULT[i], step: 0.01, format: percent, visible: (v) => (v.scanType | 0) === SCAN.TRIANGLE })),
        // points read along the scanner per cycle
        { id: 'resolution', controllerGroup: 13, label: 'Resolution', min: RES_MIN, max: RES_MAX, default: RES_DEFAULT, step: 1, wheelStep: 1, scale: 'log', normalize: resPoints, format: (v) => `${resPoints(v)} points` },
        ...colorParams(),
        { id: 'attack', label: 'Attack (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.01, step: 0.001 },
        { id: 'decay', label: 'Decay (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.2, step: 0.001 },
        { id: 'sustain', label: 'Sustain', controllerGroup: 1, min: 0, max: 1, default: 1, step: 0.01 },
        { id: 'release', label: 'Release (s)', controllerGroup: 1, min: 0.001, max: 10, default: 0.3, step: 0.001 },
        ...curveParams(),
        { id: 'gain', controllerGroup: 6, label: 'Gain', min: 0, max: 1, default: 0.5, step: 0.01 },
        { id: 'waveInterpolation', controllerGroup: 13, label: 'Waveform Interpolation', min: 0, max: 1, default: 0, step: 1, options: ['Linear', 'Spline'] },
    ],
    linked: linkDecayRelease,
    defaultState: () => imageState(null),
    normalizeState: imageState,
    view: (entry, api) => createImageView(entry, api),
    create(_ctx, _def, host) {
        const node = host.dsp.create('imagesampler'); // DSP: imagesampler.dsp.js
        const send = (m) => node.send(m);
        const feed = host.dsp.controlOnly ? null : sampleFeeder((s) => send(s?.kind === 'image'
            ? { type: 'image', width: s.width, height: s.height, rgb: s.rgb }
            : { type: 'image', width: 0, height: 0, rgb: null }));
        const midi = noteMessages(send, host.dsp);
        return {
            node,
            input: null,
            setParam: (id, value) => send({ type: 'param', id, value }),
            setState: (st) => feed?.set(st?.imageId ?? stockImageId()),
            ...midi,
            destroy: () => { midi.destroyNotes(); feed?.destroy(); node.destroy(); },
        };
    },
};
