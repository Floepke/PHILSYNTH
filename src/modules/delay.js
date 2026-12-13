// Audio and MODMIDI share the LEFT DELAY time; RIGHT DELAY only affects audio.
// MIDI events sample the current delay on arrival. Queued events retain their due time.
// Delay Unit Note: the audio delay is one period of the newest incoming note (the kernel gets
// the notes too); MIDI then passes without delay. For tuned FEEDBACK loops (plucked strings).
// Loop Tuning On: inside a sound loop the delay also subtracts the phase delay of the FILTERs in
// that loop at the note's pitch, so lowering their cutoff doesn't detune the string (Graph.tuneLoops).
import { newNoteId, captureMidiTrace, withMidiTrace } from '../modmidi.js';
import { MidiQueue } from '../midiqueue.js';
import { NoteLife } from '../notelife.js';
import { DELAY_NOTE_UNITS, NOTE_UNIT, delayParam, delayUnitParam, delaySeconds } from './delaytime.js';

const timed = { visible: (v) => (v.unit | 0) !== NOTE_UNIT };

export default {
    type: 'DELAY',
    color: '#6389bf',
    label: 'Delay (audio / MIDI)',
    acceptsMidi: true,
    midiOut: true,
    audioMidi: true,
    hasInput: true,
    hasOutput: true,
    params: [
        delayUnitParam(DELAY_NOTE_UNITS),
        delayParam('left', 'Left Delay', 250, timed),
        delayParam('right', 'Right Delay', 250, timed),
        { id: 'tune', controllerGroup: 4, label: 'Loop Tuning', min: 0, max: 1, default: 1, step: 1, options: ['Off', 'On'],
            visible: (v) => (v.unit | 0) === NOTE_UNIT },
    ],
    create(ctx, _def, host) {
        const node = host.dsp.create('delay');
        const values = { left: 250, right: 250, unit: 0, tune: 1 };
        let bpm = 120;
        let clock = 0;
        const queue = new MidiQueue();
        let pending = 0;
        const notes = new Map();
        const records = new Set();
        const now = () => Math.max(ctx?.currentTime ?? 0, clock);
        const dispatch = ({ note, type, args }) => {
            if (note.cancelled) return;
            if (type === 'noteOn') note.started = true;
            else if (type === 'noteOff') {
                note.released = true;
                // A shortened delay can make noteOff overtake noteOn. Cancel that pending note
                // rather than leaving a voice stuck when its late noteOn would otherwise arrive.
                if (!note.started) {
                    pending -= note.pending;
                    note.cancelled = true;
                    note.life.finish();
                    return;
                }
            } else if (!note.started) return;
            withMidiTrace(type === 'noteOn' ? note.trace : null, () => {
                for (const t of note.targets) if (type === 'noteOn' || note.life.targets.has(t)) t[type](note.id, ...args);
            });
            if (type === 'noteOn') note.life.start(note.targets, note.id);
            else if (type === 'noteOff') note.life.release();
        };
        const tick = (time) => {
            clock = time;
            const at = now();
            while (queue.first && queue.first.due <= at + 1e-9) {
                const event = queue.pop();
                event.note.pending--;
                if (!event.note.cancelled) pending--;
                dispatch(event);
            }
        };
        const enqueue = (note, type, args = []) => {
            const due = now() + delaySeconds(values.left, values.unit, bpm);
            const event = { note, type, args, due };
            note.pending++;
            pending++;
            queue.push(event);
            tick(now());
        };

        const inst = {
            node,
            input: node,
            get hasPendingMidi() { return pending > 0; },
            getMidiTargets: () => [],
            onNoteEnd(inId, fn) {
                const note = notes.get(inId);
                if (note) return note.life.onNoteEnd(fn);
                fn();
                return () => {};
            },
            setParam(id, value) { values[id] = value; node.param(id, value); },
            onModulated(id, value) { values[id] = value; },
            setBpm(value) { bpm = value; node.send({ type: 'bpm', value }); },
            noteOn(inId, pitch, velocity, phase = 0, time) {
                inst.noteOff(inId);
                node.send({ type: 'noteOn', id: inId, pitch, velocity, phase });
                const note = {
                    inId, id: newNoteId(), targets: [...inst.getMidiTargets()],
                    trace: captureMidiTrace(),
                    started: false, closed: false, released: false, cancelled: false, pending: 0, life: null,
                };
                note.life = new NoteLife(() => {
                    if (!note.cancelled) pending -= note.pending;
                    note.cancelled = true;
                    records.delete(note);
                    if (notes.get(inId) === note) notes.delete(inId);
                });
                notes.set(inId, note);
                records.add(note);
                const onset = Number.isFinite(time) ? time + delaySeconds(values.left, values.unit, bpm) : now() + delaySeconds(values.left, values.unit, bpm);
                enqueue(note, 'noteOn', [pitch, velocity, phase, onset]);
            },
            noteMod(inId, pitch, velocity) {
                node.send({ type: 'noteMod', notes: [[inId, pitch, velocity]] });
                const note = notes.get(inId);
                if (note && !note.cancelled) enqueue(note, 'noteMod', [pitch, velocity]);
            },
            noteOff(inId) {
                const note = notes.get(inId);
                if (!note || note.closed || note.cancelled) return;
                note.closed = true;
                enqueue(note, 'noteOff');
            },
            allOff() {
                queue.clear();
                pending = 0;
                notes.clear();
                for (const n of [...records]) {
                    n.cancelled = true;
                    if (n.started && !n.released) for (const t of n.targets) t.noteOff(n.id);
                    n.life.finish();
                }
                records.clear();
            },
            releaseTarget(target) {
                for (const n of records) {
                    const i = n.targets.indexOf(target);
                    if (i < 0) continue;
                    n.targets.splice(i, 1);
                    if (n.started && !n.released) target.noteOff(n.id);
                    if (n.started) n.life.remove(target);
                }
            },
            destroy() { inst.allOff(); stopClock(); node.destroy(); },
        };
        const stopClock = host.dsp.onClock(tick);
        return inst;
    },
};
