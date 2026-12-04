// Run: node test/midi.test.mjs   (mocks Web MIDI + DOM)
import assert from 'node:assert/strict';

const winListeners = {};
globalThis.window = {
    isSecureContext: true,
    addEventListener: (t, fn) => (winListeners[t] ??= []).push(fn),
};

class FakeInput {
    constructor(name) { this.name = name; this.state = 'connected'; this.l = []; this.opened = false; }
    addEventListener(t, fn) { if (t === 'midimessage') this.l.push(fn); }
    open() { this.opened = true; return Promise.resolve(this); }
    emit(...bytes) { this.l.forEach((fn) => fn({ data: Uint8Array.from(bytes) })); }
}
const inputs = new Map();
const accessListeners = [];
let deny = true;
let denyAs = 'SecurityError';
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    requestMIDIAccess: async () => {
        if (deny) throw Object.assign(new Error('denied'), { name: denyAs });
        return { inputs, addEventListener: (t, fn) => t === 'statechange' && accessListeners.push(fn) };
    },
} });

const { initMidi, initKeyboard, heldPitches, onHeldChange } = await import('../src/midi.js');
const calls = [];
const ids = new Map(); // MODMIDI note id -> pitch
let status = '';
let activity = 0;
const target = {
    def: { acceptsMidi: true },
    inst: {
        noteOn: (id, p, v) => { ids.set(id, p); calls.push(['on', p, v]); },
        noteOff: (id) => calls.push(['off', ids.get(id)]),
        allOff: () => calls.push(['all']),
    },
};
let shift = 0; // Output Global Transpose / Cents Offset
const midiRecorded = [];
const midi = initMidi({ getTarget: () => target, pitchOffset: () => shift, onStatus: (s) => (status = s), onActivity: () => activity++,
    onNote: (event) => midiRecorded.push(event) });

// initMidi itself does not listen to the computer keyboard (initKeyboard does)
assert.ok(!winListeners.keydown && !winListeners.keyup, 'no keyboard listeners');

// denied -> helpful status, retry possible
assert.equal(await midi.enable(), false);
assert.match(status, /Firefox.*no MIDI device.*restart Firefox/, 'Firefox silent denial explained');
denyAs = 'NotAllowedError';
const [p1, p2] = [midi.enable(), midi.enable()];
assert.equal(p1, p2, 'one request at a time');
assert.match(status, /Asking/);
assert.equal(await p1, false);
assert.match(status, /blocked.*NotAllowedError/);

// granted, but no devices yet
deny = false;
assert.equal(await midi.enable(), true);
assert.match(status, /no input devices/);

// hot-plug a controller
const ctl = new FakeInput('Arturia KeyStep');
inputs.set('1', ctl);
accessListeners.forEach((fn) => fn());
assert.match(status, /Arturia KeyStep/);
assert.ok(ctl.opened);

ctl.emit(0x90, 64, 127); // note on ch1
ctl.emit(0x93, 65, 64); // note on ch4
ctl.emit(0x90, 64, 0); // note on vel 0 == off
ctl.emit(0x81, 65, 10); // note off ch2
ctl.emit(0xb0, 123, 0); // all notes off
ctl.emit(0xfe); // active sensing ignored
assert.deepEqual(calls.splice(0), [['on', 64, 1], ['on', 65, 64 / 127], ['off', 64], ['off', 65], ['all']]);
assert.ok(activity > 0);

// every key press is a MODMIDI note with its own id; a repeated note-on releases the old one
ctl.emit(0x90, 70, 127); ctl.emit(0x90, 70, 127); ctl.emit(0x80, 70, 0);
const used = [...ids.keys()].slice(-2);
assert.notEqual(used[0], used[1]);
assert.deepEqual(calls.splice(0), [['on', 70, 1], ['off', 70], ['on', 70, 1], ['off', 70]]);

// the global transpose shifts device notes before they reach the module
shift = -2.5;
ctl.emit(0x90, 60, 127); ctl.emit(0x80, 60, 0);
assert.deepEqual(calls.splice(0), [['on', 57.5, 1], ['off', 57.5]]);
shift = 0;

// the note-off goes to the module that got the note-on, also after selecting another one
const other = [];
let current = target;
const midi2 = initMidi({ getTarget: () => current, onStatus: () => {} });
const ctl2 = new FakeInput('Second controller');
inputs.set('2', ctl2);
await midi2.enable();
ctl2.emit(0x90, 62, 127);
current = { def: { acceptsMidi: true }, inst: { noteOn: () => other.push('on'), noteOff: () => other.push('off') } };
ctl2.emit(0x80, 62, 0);
assert.deepEqual(calls.splice(0), [['on', 62, 1], ['off', 62]], 'off reached the first target');
assert.deepEqual(other, []);

// statechange again must not double-subscribe
accessListeners.forEach((fn) => fn());
ctl.emit(0x90, 60, 100);
assert.equal(calls.splice(0).length, 1);
ctl.emit(0x80, 60, 0);
calls.splice(0);

// modules with liveMidi: false (VELOCITY2CTL) never get notes from the MIDI device
const vel = [];
current = { def: { acceptsMidi: true, liveMidi: false }, inst: { noteOn: () => vel.push('on'), noteOff: () => vel.push('off') } };
ctl2.emit(0x90, 61, 127);
ctl2.emit(0x80, 61, 0);
assert.deepEqual(vel, []);
// input selection: Auto skips Linux's "Midi Through" port (it echoes notes), or one chosen input
{
    const { isThru, MIDI_AUTO } = await import('../src/midi.js');
    assert.ok(isThru('Midi Through Port-0') && isThru('Midi Through:Midi Through Port-0 14:0') && isThru('MIDI Thru'));
    assert.ok(!isThru('Arturia KeyStep 32') && !isThru('Throughput Synth'));
    const got = [];
    let st = '';
    let saved = null;
    let noTarget = 0;
    let tgt = { def: { acceptsMidi: true }, inst: { noteOn: () => got.push('on'), noteOff: () => got.push('off'), allOff() {} } };
    const thru = new FakeInput('Midi Through Port-0');
    inputs.set('3', thru);
    const m = initMidi({ getTarget: () => tgt, onStatus: (s) => (st = s), onSelect: (n) => (saved = n), onNoTarget: () => noTarget++ });
    assert.equal(m.selected(), MIDI_AUTO);
    await m.enable();
    assert.match(st, /^MIDI: Arturia KeyStep, Second controller \(ignored: Midi Through Port-0\)$/);
    assert.deepEqual(m.inputs().map((i) => [i.name, i.used, i.thru]),
        [['Arturia KeyStep', true, false], ['Second controller', true, false], ['Midi Through Port-0', false, true]]);
    thru.emit(0x90, 60, 100);
    assert.deepEqual(got, [], 'Auto ignores the Through port');
    // pick one controller: the others are ignored, a held note is released
    ctl2.emit(0x90, 61, 100);
    m.select('Arturia KeyStep');
    assert.equal(saved, 'Arturia KeyStep', 'the choice is reported for saving');
    assert.deepEqual(got.splice(0), ['on', 'off'], 'switching releases held notes');
    ctl2.emit(0x90, 62, 100); thru.emit(0x90, 62, 100);
    assert.deepEqual(got, []);
    ctl.emit(0x90, 63, 100); ctl.emit(0x80, 63, 0);
    assert.deepEqual(got.splice(0), ['on', 'off'], 'the selected input plays');
    assert.match(st, /^MIDI: Arturia KeyStep \(ignored: /);
    // even a Through port can be picked explicitly
    m.select('Midi Through Port-0');
    thru.emit(0x90, 64, 100); thru.emit(0x80, 64, 0);
    assert.deepEqual(got.splice(0), ['on', 'off']);
    // a remembered input that is not plugged in
    const gone = initMidi({ getTarget: () => tgt, onStatus: (s) => (st = s), selected: 'Old Keyboard' });
    await gone.enable();
    assert.match(st, /"Old Keyboard" is not connected/);
    ctl.emit(0x90, 65, 100);
    // only Through ports in Auto
    inputs.delete('1'); inputs.delete('2');
    m.select(MIDI_AUTO);
    assert.match(st, /only Through ports found/);
    // notes with no module to play them are reported
    m.select('Midi Through Port-0');
    tgt = null;
    thru.emit(0x90, 66, 100);
    assert.equal(noTarget, 1, 'no target: reported');
    inputs.delete('3');
    inputs.set('1', ctl); inputs.set('2', ctl2);
    calls.splice(0);
}
const { default: vel2ctl } = await import('../src/modules/velocity2ctl.js');
assert.equal(vel2ctl.acceptsMidi, true, 'clips and MIDI cables still play it');
assert.equal(vel2ctl.liveMidi, false);
// computer keyboard: Q..P white keys from C4, the number row the black keys
{
    let kbTarget = target;
    let resumed = 0;
    let missing = 0;
    let range;
    initKeyboard({ getTarget: () => kbTarget, onActivity: () => resumed++, onNoTarget: () => missing++,
        onOctaveChange: (low, high) => { range = [low, high]; } });
    const fire = (type, code, o = {}) => {
        const e = { type, code, repeat: false, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false,
            target: { closest: () => null }, prevented: false, ...o };
        e.preventDefault = () => { e.prevented = true; };
        (winListeners[type] ?? []).forEach((fn) => fn(e));
        return e;
    };
    calls.splice(0);
    const codes = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP'];
    for (const c of codes) { assert.ok(fire('keydown', c).prevented); fire('keyup', c); }
    const white = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76];
    assert.deepEqual(calls.splice(0), white.flatMap((p) => [['on', p, 0.8], ['off', p]]));
    assert.ok(resumed >= 10, 'audio resumed');
    fire('keydown', 'Digit2'); fire('keyup', 'Digit2');
    fire('keydown', 'Digit0'); fire('keyup', 'Digit0');
    assert.deepEqual(calls.splice(0), [['on', 61, 0.8], ['off', 61], ['on', 75, 0.8], ['off', 75]]);
    // held key repeats do not retrigger; chords work
    fire('keydown', 'KeyQ'); fire('keydown', 'KeyQ', { repeat: true }); fire('keydown', 'KeyE');
    fire('keyup', 'KeyE'); fire('keyup', 'KeyQ');
    assert.deepEqual(calls.splice(0), [['on', 60, 0.8], ['on', 64, 0.8], ['off', 64], ['off', 60]]);
    // ignored: typing in a field, modifiers, keys already handled, other keys
    assert.ok(!fire('keydown', 'KeyQ', { target: { closest: () => ({}) } }).prevented);
    fire('keydown', 'KeyQ', { ctrlKey: true });
    fire('keydown', 'KeyQ', { metaKey: true });
    fire('keydown', 'KeyQ', { defaultPrevented: true });
    fire('keydown', 'KeyA'); fire('keydown', 'KeyS'); fire('keydown', 'Digit1');
    assert.deepEqual(calls.splice(0), []);
    // the off reaches the module that got the note; window blur releases held keys
    fire('keydown', 'KeyW');
    kbTarget = null;
    fire('keydown', 'KeyT');
    assert.equal(missing, 1, 'no target: reported');
    fire('keyup', 'KeyW');
    kbTarget = target;
    fire('keydown', 'KeyR');
    (winListeners.blur ?? []).forEach((fn) => fn({}));
    fire('keyup', 'KeyR');
    assert.deepEqual(calls.splice(0), [['on', 62, 0.8], ['off', 62], ['on', 65, 0.8], ['off', 65]]);

    // held keys (blue on the piano roll keyboard): played pitches before Global Transpose, chords,
    // also without a module to play them; released by keyup, blur and repeats change nothing
    let changes = 0;
    const stop = onHeldChange(() => changes++);
    const base = heldPitches(); // notes still held on the MIDI devices of the tests above
    const mine = () => [...heldPitches()].filter((p) => !base.has(p)).sort((a, b) => a - b);
    shift = 12;
    fire('keydown', 'KeyQ'); fire('keydown', 'KeyE');
    assert.deepEqual(mine(), [60, 64], 'chord held, untransposed');
    assert.equal(changes, 2);
    fire('keydown', 'KeyQ', { repeat: true });
    assert.equal(changes, 2, 'repeat: no change');
    fire('keyup', 'KeyQ');
    assert.deepEqual(mine(), [64]);
    kbTarget = null;
    fire('keydown', 'KeyT');
    assert.deepEqual(mine(), [64, 67], 'shown even when no module plays it');
    (winListeners.blur ?? []).forEach((fn) => fn({}));
    assert.deepEqual(mine(), [], 'blur releases every key');
    fire('keyup', 'KeyT');
    const n = changes;
    stop();
    fire('keydown', 'KeyQ'); fire('keyup', 'KeyQ');
    assert.equal(changes, n, 'unsubscribed');
    shift = 0;
    kbTarget = target;
    calls.splice(0);

    // Octave changes affect new computer-keyboard notes only; held keys still release correctly.
    fire('keydown', 'KeyQ');
    fire('keydown', 'Minus');
    assert.deepEqual(range, [48, 64]);
    fire('keydown', 'KeyE');
    fire('keyup', 'KeyQ');
    fire('keyup', 'KeyE');
    assert.deepEqual(calls.splice(0), [['on', 60, 0.8], ['on', 52, 0.8], ['off', 60], ['off', 52]]);
    fire('keydown', 'Equal');
    fire('keydown', 'Equal', { repeat: true });
    fire('keydown', 'KeyQ'); fire('keyup', 'KeyQ');
    assert.deepEqual(range, [60, 76], 'auto-repeat does not scroll through octaves');
    assert.deepEqual(calls.splice(0), [['on', 60, 0.8], ['off', 60]]);
    for (const code of ['Minus', 'Equal']) for (const props of [
        { ctrlKey: true }, { metaKey: true }, { altKey: true }, { defaultPrevented: true }, { isComposing: true },
        { target: { closest: () => ({}) } },
    ]) assert.equal(fire('keydown', code, props).prevented, false, 'octave shortcuts respect editing and modifiers');
    assert.deepEqual(range, [60, 76]);
    for (let i = 0; i < 15; i++) fire('keydown', 'Minus');
    assert.deepEqual(range, [0, 16], 'lowest keyboard octave starts at MIDI 0');
    fire('keydown', 'KeyQ'); fire('keyup', 'KeyQ');
    assert.deepEqual(calls.splice(0), [['on', 0, 0.8], ['off', 0]]);
    for (let i = 0; i < 25; i++) fire('keydown', 'Equal');
    assert.deepEqual(range, [120, 127], 'highest octave reaches MIDI 127');
    fire('keydown', 'KeyT'); fire('keyup', 'KeyT');
    fire('keydown', 'KeyP'); fire('keyup', 'KeyP');
    assert.deepEqual(calls.splice(0), [['on', 127, 0.8], ['off', 127]], 'out-of-range keys do not emit invalid MIDI pitches');
    for (let i = 0; i < 5; i++) fire('keydown', 'Minus');
    assert.deepEqual(range, [60, 76], 'can return to the original range');
}
// Recording observes raw device pitches, original event times and independent port/channel keys.
{
    const recorded = [];
    const recorderMidi = initMidi({ getTarget: () => target, pitchOffset: () => shift, onStatus() {}, onNote: (event) => recorded.push(event) });
    const input = new FakeInput('Recording controller');
    inputs.set('recording', input);
    await recorderMidi.enable();
    accessListeners.forEach((fn) => fn());
    const emit = (source, timeStamp, ...bytes) => source.l.forEach((fn) => fn({ data: Uint8Array.from(bytes), timeStamp }));
    shift = 12;
    emit(input, 1000, 0x90, 60, 64);
    emit(input, 1010, 0x91, 60, 127);
    emit(ctl, 1020, 0x90, 60, 100);
    emit(input, 1100, 0x80, 60, 0);
    emit(input, 1110, 0x91, 60, 0);
    const ons = recorded.filter((event) => event.type === 'on');
    assert.deepEqual(ons.map(({ pitch, velocity, time }) => [pitch, velocity, time]),
        [[60, 64 / 127, 1], [60, 1, 1.01], [60, 100 / 127, 1.02]]);
    assert.equal(new Set(ons.map((event) => event.key)).size, 3, 'ports and channels have independent recording keys');
    const offs = recorded.filter((event) => event.type === 'off');
    assert.deepEqual(offs.map((event) => event.key), ons.slice(0, 2).map((event) => event.key));
    emit(input, 1120, 0xb1, 123, 0);
    assert.equal(recorded.at(-1).type, 'allOff');
    assert.ok(ons[1].key.startsWith(recorded.at(-1).prefix));
    recorderMidi.select('Recording controller');
    assert.equal(recorded.at(-1).type, 'allOff', 'switching MIDI inputs closes recorded held notes');
    input.state = 'disconnected';
    const beforeDisconnect = midiRecorded.length;
    accessListeners.forEach((fn) => fn({ port: Object.assign(input, { type: 'input' }) }));
    assert.ok(midiRecorded.length > beforeDisconnect, 'disconnecting a controller releases recorded notes');
    assert.equal(midiRecorded.at(-1).type, 'allOff');
    inputs.delete('recording');
    shift = 0;
    calls.splice(0);
}
console.log('all midi tests passed');
