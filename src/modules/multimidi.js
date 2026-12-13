// MULTIMIDI: a MODMIDI processor (see src/modmidi.js). It receives notes (when selected, or
// through a MIDI cable from another MULTIMIDI) and sends them on through its MIDI cables
// (Shift+drag) to OSC / Patch / MULTIMIDI modules.
//
// Every note gets its own drift: two smooth random generators (pitch and velocity) per note, so
// a chord drifts apart like detuned analog voices. Transpose and Finetune are added to the
// note's float pitch; the result is sent as noteMod updates and the synth glides to it.
// Several MULTIMIDIs can feed one synth in parallel (each plays its own copy of the note);
// chained MULTIMIDIs add up.
//
// Phase: the phase every note starts with (MODMIDI phase, 0..1), added to the incoming phase.
// Random Phase: every note starts its waveform at its own random point of the cycle on top of that:
// 0 % = no random offset, 100 % = anywhere in the cycle. The offset is drawn once per note
// (so chained MULTIMIDIs add up here too). OSC and LFO start their wave at the phase they receive,
// ENVELOPE starts its curve there.
// Velocity: overall level, scales every outgoing velocity (100 % = unchanged, 0 % = silent).
// Velocity Sense: On = the incoming velocity follows the response curve; Off = fixed: the
// response is 1, however hard it was played (key trim, Velocity and Velocity Drift still apply).
// Velocity mapping: a response curve maps incoming velocity, then the incoming pitch's key-map
// trim and the Velocity controller scale it. Fixed mode bypasses the response curve, not the trim.
// Overtone: plays the note's n-th overtone, (n + 1) × the fundamental frequency (0 = fundamental).
// Random Delay: sample one 0..maximum delay per note, keeping that offset for its
// onset, modulation, and release so short notes retain their length.
// Route Mode: which MIDI cables a note goes out of. Sent to All = every cable (each target plays
// its own copy); Round Robin = one cable per note, the next one in cable order each time;
// Random = one random cable per note; Random (no repeat) = random, but never the same cable
// twice in a row. A note's noteMod / noteOff follow the cable its noteOn took.
import { phaseLabel } from './lfo.js';
import { pctNum } from '../params.js';
import { createMidiScheduler } from '../midischedule.js';
import { MidiQueue } from '../midiqueue.js';
import { KEYS, mapAt, normalizeMap } from './pitch2ctl.dsp.js';
import { createKeyMapView } from './pitch2ctlview.js';
import { curvePolyline, defaultCurve, normalizeCurve, sampleAt } from '../curve.js';
import { createCurveEditor } from '../curveeditor.js';

const RELEASE_KEEP_S = 6; // released notes keep drifting through the synth's release tail
const fullVelocityMap = () => new Array(KEYS).fill(1);
const velocityState = (state) => ({
    velocityMap: normalizeMap(Array.from({ length: KEYS }, (_, key) =>
        Number.isFinite(state?.velocityMap?.[key]) ? state.velocityMap[key] : 1)),
    velocityCurve: normalizeCurve(state?.velocityCurve),
});

function velocityView(entry, api) {
    const el = document.createElement('div');
    const keys = createKeyMapView({
        ...api, title: 'Velocity per key', getMap: () => entry.state.velocityMap,
        save: (map) => api.setState({ ...entry.state, velocityMap: map }),
        buttons: [{ text: 'Reset', title: 'Restore every key to 100 % velocity', action: fullVelocityMap }],
        hint: 'Drag to trim velocity per incoming key · Shift+drag: straight line',
        ariaLabel: 'Velocity trim: one independent value per MIDI key',
    });
    el.append(keys.el);
    let source = entry.state.velocityCurve;
    const curve = createCurveEditor({
        curve: source, color: api.color, title: 'Velocity response', mapping: true,
        labels: { x0: '0', x1: 'Input velocity →', y1: 'Output velocity ↑' },
        formatX: (x) => `in ${Math.round(x * 100)} %`,
        formatY: (y) => `out ${Math.round(y * 100)} %`,
        beginEdit: api.beginEdit, endEdit: api.endEdit,
        onChange: (value) => {
            api.setState({ ...entry.state, velocityCurve: value });
            source = entry.state.velocityCurve;
        },
    });
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Reset response';
    reset.title = 'Restore the linear velocity response (input = output)';
    reset.onclick = () => {
        api.beginEdit?.();
        api.setState({ ...entry.state, velocityCurve: defaultCurve() });
        refresh();
        api.endEdit?.();
    };
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Response curve, then per-key trim, then Velocity and Velocity Drift. Velocity Sense Off bypasses the response curve.';
    curve.el.append(reset, hint);
    el.append(curve.el);
    function refresh() {
        keys.refresh();
        if (source !== entry.state.velocityCurve) {
            source = entry.state.velocityCurve;
            curve.set(source);
        }
    }
    return { el, refresh };
}

// Random value: every 1/rate seconds a new random destination, reached along a linear
// ramp. Starts at a random value so every note has its own offset;
// rate 0 holds the value.
export class Drifter {
    constructor(bipolar, rand = Math.random) {
        this.rand = () => (bipolar ? rand() * 2 - 1 : rand());
        this.value = this.from = this.rand();
        this.to = this.rand();
        this.t = 0;
    }

    step(seconds, rate) {
        if (rate <= 0 || seconds <= 0) return this.value;
        this.t += seconds * rate;
        if (this.t >= 1) {
            this.from = this.value;
            this.to = this.rand();
            this.t %= 1;
        }
        this.value = this.from + (this.to - this.from) * this.t;
        return this.value;
    }
}

const wrapPhase = (p) => p - Math.floor(p); // into [0, 1)
const st = (v) => `${v > 0 ? '+' : ''}${v} st`;
const cents = (v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(2)} ct`;
const hz = (v) => (v ? `${v < 10 ? v.toFixed(2) : v.toFixed(1)} Hz` : 'Hold');

// Overtone n = harmonic n + 1: n + 1 times the fundamental's frequency (1 = octave, 2 = octave +
// fifth, 3 = two octaves ...), i.e. 12·log2(n + 1) semitones up. Whole numbers only (also when modulated).
export const overtoneOf = (v) => Math.min(128, Math.max(0, Math.round(+v || 0)));
export const overtoneSemitones = (v) => 12 * Math.log2(overtoneOf(v) + 1);
export const VEL_SENSE = ['Off (fixed)', 'On'];
export const ROUTE_MODES = ['Sent to All', 'Round Robin', 'Random', 'Random (no repeat)'];
export const routeModeOf = (v) => Math.min(ROUTE_MODES.length - 1, Math.max(0, Math.round(+v || 0)));
// -> the targets one new note goes to; `last` is the target the previous note took (or null)
export function routeTargets(mode, targets, last, rand = Math.random) {
    const m = routeModeOf(mode);
    if (m === 0 || targets.length <= 1) return targets;
    if (m === 1) return [targets[(targets.indexOf(last) + 1) % targets.length]];
    const pool = m === 3 && targets.includes(last) ? targets.filter((t) => t !== last) : targets;
    return [pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))]];
}

function overtoneLabel(v) {
    const n = overtoneOf(v);
    return n ? `${n} (×${n + 1}, +${overtoneSemitones(n).toFixed(2)} st)` : 'Fundamental';
}

export default {
    type: 'MULTIMIDI',
    color: '#b84d4e',
    label: 'MultiMIDI (pitch/velocity/phase)',
    acceptsMidi: true,
    midiOut: true, // its cables carry MODMIDI notes, not audio
    hasInput: false,
    hasOutput: true,
    defaultState: () => ({ velocityMap: fullVelocityMap(), velocityCurve: defaultCurve() }),
    normalizeState: velocityState,
    view: velocityView,
    params: [
        { id: 'routeMode', controllerGroup: 2, label: 'Route Mode', min: 0, max: ROUTE_MODES.length - 1, default: 0, step: 1, options: ROUTE_MODES },
        { id: 'transpose', controllerGroup: 3, label: 'Transpose', min: -48, max: 48, default: 0, step: 1, format: st },
        { id: 'finetune', controllerGroup: 3, label: 'Finetune', min: -1, max: 1, default: 0, step: 0.0001, wheelStep: 0.0001, format: cents },
        { id: 'overtone', controllerGroup: 3, label: 'Overtone', min: 0, max: 128, default: 0, step: 1, format: overtoneLabel },
        { id: 'drift', controllerGroup: 3, label: 'Pitch Drift', min: 0, max: 12, default: 0, step: 0.0001, wheelStep: 0.0001, format: (v) => `±${(v * 100).toFixed(2)} ct` },
        { id: 'driftFreq', controllerGroup: 3, label: 'Pitch Drift Frequency', min: 0, max: 20, default: 1, step: 0.01, format: hz },
        { id: 'velSense', controllerGroup: 12, label: 'Velocity Sense', min: 0, max: 1, default: 1, step: 1, options: VEL_SENSE },
        { id: 'velocity', controllerGroup: 12, label: 'Velocity', min: 0, max: 1, default: 1, step: 0.0001, format: (v) => `${pctNum(v * 100)} %` },
        { id: 'velDrift', controllerGroup: 12, label: 'Velocity Drift', min: 0, max: 1, default: 0, step: 0.0001, format: (v) => `-${pctNum(v * 100)} %` },
        { id: 'velDriftFreq', controllerGroup: 12, label: 'Velocity Drift Frequency', min: 0, max: 20, default: 1, step: 0.01, format: hz },
        { id: 'phase', controllerGroup: 9, label: 'Phase', min: 0, max: 1, default: 0, step: 0.0001, format: phaseLabel },
        { id: 'randomPhase', controllerGroup: 9, label: 'Random Phase', min: 0, max: 1, default: 0, step: 0.0001, format: (v) => `${pctNum(v * 100)} %` },
        { id: 'randomDelay', controllerGroup: 14, label: 'Random Delay', min: 0, max: 5000, default: 0, step: 1, format: (v) => `${Math.round(v)} ms` },
    ],
    create(ctx, _def, host, { rand = Math.random } = {}) {
        // no DSP: its controllers live here; the node only receives modulation (LFO -> Transpose ...)
        const ctl = host.dsp.create('none');

        const v = { transpose: 0, finetune: 0, drift: 0, driftFreq: 1, velocity: 1, overtone: 0, routeMode: 0, velSense: 1, velDrift: 0, velDriftFreq: 1, randomPhase: 0, randomDelay: 0, phase: 0 };
        // Incoming id -> per-note pitch/velocity drift, including its delayed release tail.
        const notes = new Map();
        const expiries = new MidiQueue();
        let dirty = false;
        let lastRoute = null; // the target the previous note went to (Round Robin / no repeat)
        const midi = createMidiScheduler(ctx, host.dsp, () => {
            const targets = routeTargets(v.routeMode, inst.getMidiTargets(), lastRoute, rand);
            if (targets.length === 1) lastRoute = targets[0];
            return targets;
        });
        let lastTime = null;
        let state = velocityState(null);
        let velocityPoly = curvePolyline(state.velocityCurve.points);
        let mappingVersion = 0;
        let overtone = 0;

        const mapNote = (n) => {
            if (n.mappingVersion === mappingVersion) return;
            n.response = sampleAt(velocityPoly, n.vel);
            n.trim = mapAt(state.velocityMap, n.pitch);
            n.mappingVersion = mappingVersion;
        };
        const pitchOf = (n) => n.pitch + v.transpose + v.finetune + overtone + v.drift * n.pd.value;
        const velocityOf = (n) => Math.max(0, (v.velSense >= 0.5 ? n.response : 1)
            * n.trim * Math.min(1, Math.max(0, v.velocity)) * (1 - v.velDrift * n.vd.value));
        const update = (inId, n) => {
            mapNote(n);
            const pitch = pitchOf(n);
            const velocity = velocityOf(n);
            if (Math.abs(pitch - n.outPitch) < 1e-6 && Math.abs(velocity - n.outVelocity) < 1e-4) return;
            n.outPitch = pitch;
            n.outVelocity = velocity;
            midi.noteMod(inId, pitch, velocity);
        };
        const tick = (time) => {
            const dt = lastTime === null ? 0 : Math.min(0.1, time - lastTime);
            lastTime = time;
            while (expiries.first && time > expiries.first.due) {
                const { inId, note } = expiries.pop();
                if (notes.get(inId) === note) notes.delete(inId);
            }
            const pitchDrift = v.drift && v.driftFreq > 0;
            const velocityDrift = v.velDrift && v.velDriftFreq > 0;
            if (!dirty && !pitchDrift && !velocityDrift) return;
            dirty = false;
            for (const [inId, n] of notes) {
                if (pitchDrift) n.pd.step(dt, v.driftFreq);
                if (velocityDrift) n.vd.step(dt, v.velDriftFreq);
                update(inId, n);
            }
        };

        const inst = {
            node: null,
            input: null,
            ctl,
            get hasPendingMidi() { return midi.hasPending; },
            getMidiTargets: () => [], // set by the patch: instances this module is MIDI-cabled to
            setState(value) {
                state = velocityState(value);
                velocityPoly = curvePolyline(state.velocityCurve.points);
                mappingVersion++;
                dirty = true;
            },
            setParam(id, val) {
                if (v[id] !== val) dirty = true;
                v[id] = val; // pitch/velocity changes reach the notes on the next clock tick
                if (id === 'overtone') overtone = overtoneSemitones(val);
                ctl.param(id, val);
            },
            onModulated(id, val) {
                if (v[id] !== val) dirty = true;
                v[id] = val;
                if (id === 'overtone') overtone = overtoneSemitones(val);
            },
            noteOn(inId, pitch, vel, phase = 0, time) {
                inst.noteOff(inId); // same id again: release the old copy first
                expiries.remove(notes.get(inId)?.expiry);
                const n = { pitch, vel, pd: new Drifter(true, rand), vd: new Drifter(false, rand), off: null, expiry: null };
                const delay = Math.max(0, Math.min(5000, v.randomDelay));
                n.delay = delay ? rand() * delay / 1000 : 0;
                const amount = Math.min(1, Math.max(0, v.randomPhase));
                n.phase = wrapPhase((Number.isFinite(phase) ? phase : 0) + (Number(v.phase) || 0) + (amount ? rand() * amount : 0));
                mapNote(n);
                n.outPitch = pitchOf(n);
                n.outVelocity = velocityOf(n);
                notes.set(inId, n);
                midi.noteOn(inId, n.outPitch, n.outVelocity, n.phase, n.delay, time);
            },
            noteMod(inId, pitch, vel) {
                const n = notes.get(inId);
                if (!n) return;
                if (n.pitch !== pitch || n.vel !== vel) n.mappingVersion = -1;
                n.pitch = pitch;
                n.vel = vel;
                update(inId, n);
            },
            noteOff(inId) {
                const n = notes.get(inId);
                if (!n || n.off !== null) return;
                n.off = midi.now();
                n.expiry = expiries.push({ inId, note: n, due: n.off + RELEASE_KEEP_S + n.delay });
                midi.noteOff(inId);
            },
            allOff() {
                notes.clear();
                expiries.clear();
                midi.allOff();
            },
            // a MIDI cable to `t` was removed: release the notes it got from us
            releaseTarget: midi.releaseTarget,
            destroy() {
                midi.destroy();
                notes.clear();
                expiries.clear();
                stopClock();
                ctl.destroy();
            },
        };
        // drift runs on the audio clock (keeps running in background tabs, unlike timers)
        const stopClock = host.dsp.onClock(tick);
        return inst;
    },
};
