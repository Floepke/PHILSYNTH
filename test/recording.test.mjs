import assert from 'node:assert/strict';
import { MidiRecorder } from '../src/seq/recording.js';
import { Transport } from '../src/transport.js';
import { AudioTransport } from '../src/audiotransport.js';
import { Playback } from '../src/dsp/playback.js';
import { emptySong, addClip, addAutoClip, cloneClip, setSig } from '../src/song.js';
import { createRecordingFile, readRecordingPeaks, recoverRecordingFile, MAX_RECORDING_CHUNK_FRAMES } from '../src/audioeditor/recordingfile.js';
import { createRecordingBuffer, RecordingBuffer, RECORDING_STOPPED, RECORDING_OVERRUN, RECORDING_TEMPO_CHANGED } from '../src/audioeditor/recordingbuffer.js';
import { parseWav } from '../src/samples.js';
import { mkdtempSync, openSync, closeSync, readSync, writeSync, fstatSync, ftruncateSync, fsyncSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Graph } from '../src/dsp/graph.js';
import { RecordingSchedule } from '../src/audioeditor/recordingschedule.js';

const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-7, message ?? `${a} != ${b}`);

// Audio-clock count-in and lane collisions gate the capture at exact sample boundaries.
{
    const graph = new Graph({ kernels: { constant: class {
        process(_input, output) { output[0][0].fill(0.5); output[0][1].fill(-0.5); return true; }
    } } });
    graph.add(1, 'bus');
    graph.add(2, 'constant');
    graph.connect(2, 1);
    const song = emptySong();
    addClip(song, { start: 0.5, length: 1, y: 0 });
    const tr = { playing: true, generation: 1, scope: [], pos: 0, elapsed: -0.25,
        getBpm: () => 60, layers: () => [{ song }] };
    const schedule = new RecordingSchedule(graph, tr, 128);
    const buffer = createRecordingBuffer(257, 2), ring = new RecordingBuffer(buffer);
    schedule.add({ handle: 1, buffer, lane: 0, scope: [], from: 0 });
    schedule.start([]);
    schedule.process();
    graph.render(new Float32Array(128), new Float32Array(128));
    const samples = [new Float32Array(128), new Float32Array(128)];
    assert.equal(ring.read(samples), 64, 'only samples between count-in and the existing clip are captured');
    assert.ok(samples[0].subarray(0, 64).every((value) => value === 0.5));
    assert.ok(samples[1].subarray(0, 64).every((value) => value === -0.5));
    assert.equal(ring.state, RECORDING_STOPPED);
    assert.equal(ring.tempo, 60);
}

// Capture uses the tempo at the end of count-in and stops before a later tempo change.
{
    const graph = new Graph({ kernels: { constant: class {
        process(_input, output) { output[0][0].fill(0.5); output[0][1].fill(0.5); return true; }
    } } });
    graph.add(1, 'bus'); graph.add(2, 'constant'); graph.connect(2, 1);
    const song = emptySong();
    let bpm = 120;
    const tr = { playing: true, generation: 1, scope: [], pos: 0, elapsed: -2,
        getBpm: () => bpm, layers: () => [{ song }] };
    const schedule = new RecordingSchedule(graph, tr, 128);
    const buffer = createRecordingBuffer(257, 1), ring = new RecordingBuffer(buffer);
    schedule.add({ handle: 1, buffer, lane: 0, scope: [], from: 0 });
    schedule.start([]);
    schedule.process(); graph.render(new Float32Array(128), new Float32Array(128));
    bpm = 60; tr.elapsed = 0;
    schedule.process(); graph.render(new Float32Array(128), new Float32Array(128));
    assert.equal(ring.tempo, 60);
    assert.equal(ring.read([new Float32Array(128)]), 128);
    bpm = 90; tr.pos = 1;
    schedule.process(); graph.render(new Float32Array(128), new Float32Array(128));
    assert.equal(ring.read([new Float32Array(128)]), 0);
    assert.equal(ring.state, RECORDING_TEMPO_CHANGED);
}

function setup({ start = 4, length = 4 } = {}) {
    const song = emptySong();
    const clip = addClip(song, { start, length, target: 1 });
    song.selected = clip.id;
    const beats = [], events = [], errors = [];
    let now = 0, commits = 0, edits = 0;
    const transport = new Transport({
        getSong: () => song, getBpm: () => bpm, getTarget: () => ({
            noteOn: (...args) => events.push(['on', ...args]),
            noteOff: (...args) => events.push(['off', ...args]),
        }),
        now: () => now,
        ticker: () => ({ start() {}, stop() {} }),
        onCountBeat: (beat) => beats.push([beat, now]),
        onState: () => recorder.update(),
    });
    let bpm = 120;
    const recorder = new MidiRecorder({
        transport, song: () => song, clip: () => song.clips.find((c) => c.id === song.selected),
        onState() {}, onNotes: () => edits++, onCommit: () => commits++, onError: (message) => errors.push(message),
    });
    const run = (ms) => {
        const end = now + ms;
        while (now < end - 1e-8) {
            now = Math.min(end, now + 5);
            transport.tick();
            recorder.update();
        }
    };
    const input = (type, key = 'device:0:60', pitch = 60, velocity = 0.75) => recorder.input({ type, key, pitch, velocity });
    return {
        song, clip, transport, recorder, run, input, beats, events, errors,
        commits: () => commits, edits: () => edits, tempo: (value) => { bpm = value; },
    };
}

// Arming alone neither starts transport nor creates clips; count-in waits at the cursor.
{
    const h = setup();
    h.clip.notes.push({ pitch: 48, start: 1, length: 1, vel: 0.5 });
    h.transport.seek(5.25);
    h.recorder.arm();
    assert.equal(h.transport.playing, false);
    assert.equal(h.song.clips.length, 1);
    h.recorder.start();
    assert.equal(h.transport.countingIn, true);
    near(h.transport.pos, 5.25);
    h.input('on');
    h.run(1995);
    h.input('off');
    assert.equal(h.clip.notes.length, 1, 'notes released entirely during count-in are ignored');
    assert.equal(h.events.length, 0, 'even chased notes wait for the count-in');
    near(h.transport.pos, 5.25);
    assert.deepEqual(h.beats, [[0, 0], [1, 500], [2, 1000], [3, 1500]]);
    h.run(10);
    assert.equal(h.transport.countingIn, false);
    assert.ok(h.events.some(([type]) => type === 'on'), 'playback starts after one whole bar');
    h.input('on', 'a', 60, 0.25);
    h.input('on', 'b', 64, 1);
    h.run(115);
    h.input('off', 'a');
    h.run(80);
    h.input('off', 'b');
    assert.deepEqual(h.clip.notes.slice(1).map(({ pitch, vel }) => [pitch, vel]), [[60, 0.25], [64, 1]]);
    near(h.clip.notes[1].start, 1.26);
    near(h.clip.notes[1].length, 0.23);
    near(h.clip.notes[2].length, 0.39);
    h.transport.stop();
    assert.equal(h.recorder.armed, false);
    assert.equal(h.commits(), 1, 'the entire take is one undoable edit');
}

// Early notes held across the count-in boundary start exactly at the take's start.
for (const loop of [false, true]) {
    const h = setup();
    h.transport.seek(loop ? 4 : 5);
    h.recorder.arm();
    h.recorder.start({ loop });
    h.run(1975);
    h.input('on', 'early', 64, 0.6);
    h.run(125);
    h.input('off', 'early');
    assert.equal(h.clip.notes.length, 1);
    near(h.clip.notes[0].start, loop ? 0 : 1);
    near(h.clip.notes[0].length, 0.2, 'duration excludes the count-in');
    assert.equal(h.clip.notes[0].pitch, 64);
    assert.equal(h.clip.notes[0].vel, 0.6);
    h.transport.stop();
    assert.equal(h.commits(), 1, 'early notes belong to the same undoable take');
}

// Releasing or all-off during count-in clears pending notes rather than recording phantom notes.
{
    const h = setup();
    h.recorder.arm();
    h.recorder.start({ loop: true });
    h.run(1900);
    h.input('on', 'released');
    h.input('on', 'device:0:60');
    h.input('off', 'released');
    h.recorder.input({ type: 'allOff', prefix: 'device:' });
    assert.equal(h.recorder.held.size, 0);
    h.run(200);
    h.transport.stop();
    assert.equal(h.clip.notes.length, 0);
    assert.equal(h.commits(), 0);
}

// Stopping just after the boundary captures an early note even without a note-off.
{
    const h = setup();
    h.recorder.arm();
    h.recorder.start({ loop: true });
    h.run(1980);
    h.input('on');
    h.run(120);
    h.transport.stop();
    assert.equal(h.clip.notes.length, 1);
    near(h.clip.notes[0].start, 0);
    near(h.clip.notes[0].length, 0.2);
}

// The meter at the recording start controls the count-in, including denominator and hidden lines.
{
    const h = setup({ start: 4, length: 8 });
    setSig(h.song, 4, 7, 8, []);
    h.transport.seek(5);
    h.recorder.arm();
    h.recorder.start();
    h.run(1745);
    assert.equal(h.transport.countingIn, true);
    assert.deepEqual(h.beats.map(([beat]) => beat), [0, 1, 2, 3, 4, 5, 6]);
    h.run(10);
    assert.equal(h.transport.countingIn, false);
    near(h.transport.pos, 5.01);
    h.transport.stop();
    assert.equal(h.commits(), 0, 'an empty take adds no undo step');
}

// Tempo changes affect the count-in on the same musical clock as playback.
{
    const h = setup();
    h.recorder.arm();
    h.recorder.start({ loop: true });
    h.run(500);
    h.tempo(60);
    h.run(2995);
    assert.equal(h.transport.countingIn, true);
    h.run(10);
    assert.equal(h.transport.countingIn, false);
    assert.deepEqual(h.beats, [[0, 0], [1, 500], [2, 1500], [3, 2500]]);
}

// Loop recording overdubs on every pass; a held note is split at every boundary.
{
    const h = setup({ length: 1 });
    const linked = cloneClip(h.song, h.clip);
    h.recorder.arm();
    h.recorder.start({ loop: true });
    h.run(2100);
    h.input('on', 'held', 60);
    h.run(1300);
    h.input('off', 'held');
    h.input('on', 'new', 67);
    h.run(50);
    h.input('off', 'new');
    near(h.clip.notes[0].start, 0.2);
    near(h.clip.notes[0].length, 0.8);
    near(h.clip.notes[1].start, 0);
    near(h.clip.notes[1].length, 1);
    near(h.clip.notes[2].start, 0);
    near(h.clip.notes[2].length, 0.8);
    near(h.clip.notes[3].start, 0.8);
    near(h.clip.notes[3].length, 0.1);
    assert.equal(linked.notes, h.clip.notes, 'linked clips retain shared notes');
    assert.ok(h.clip.notes.every((n) => n.start >= 0 && n.start + n.length <= h.clip.length + 1e-7));
    assert.equal(h.transport.playing, true);
    assert.ok(h.edits() >= 3, 'completed loop segments are published for next-pass playback');
    h.input('on', 'stop', 72);
    h.run(20);
    h.transport.stop();
    assert.equal(h.clip.notes.at(-1).pitch, 72);
    near(h.clip.notes.at(-1).length, 0.04);
    assert.equal(h.recorder.held.size, 0);
    assert.equal(h.recorder.armed, false);
}

// Normal recording continues past both the clip and song end, ignoring the restart point.
{
    const h = setup({ length: 1 });
    h.transport.seek(4.5);
    h.song.restart = 4;
    h.recorder.arm();
    h.recorder.start();
    h.run(2050);
    h.input('on');
    h.run(300);
    assert.equal(h.transport.playing, true);
    near(h.transport.pos, 5.2);
    h.run(2200);
    near(h.transport.pos, 9.6);
    h.input('off');
    h.run(2000);
    h.transport.stop();
    near(h.clip.length, 8, 'trailing silence is trimmed to the barline after the note');
    near(h.clip.notes[0].start, 0.6);
    near(h.clip.notes[0].length, 5);
    assert.equal(h.recorder.armed, false);
    assert.equal(h.commits(), 1);
    assert.equal(h.transport.continuous, false);
}

// Empty extended takes restore their original length without adding an undo step.
{
    const h = setup({ length: 1 });
    h.transport.seek(4);
    h.recorder.arm();
    h.recorder.start();
    h.run(5000);
    assert.equal(h.transport.playing, true);
    assert.ok(h.clip.length > 1);
    h.transport.stop();
    near(h.clip.length, 1);
    assert.equal(h.commits(), 0);
}

// Held notes end on stop, with bar rounding in song time and the current meter.
{
    const h = setup({ start: 5, length: 12 });
    setSig(h.song, 4, 3, 4);
    h.transport.seek(5);
    h.recorder.arm();
    h.recorder.start();
    h.run(1600);
    h.input('on');
    h.run(1000);
    h.transport.stop({ to: 5 });
    near(h.clip.notes[0].start, 0.2);
    near(h.clip.notes[0].length, 2);
    near(h.clip.length, 5, 'absolute note end 7.2 rounds up to barline 10');
}

// Existing notes must not be trimmed away; disarming restores normal playback bounds.
{
    const h = setup({ length: 12 });
    h.clip.notes.push({ pitch: 48, start: 8, length: 1, vel: 0.5 });
    h.transport.seek(4);
    h.recorder.arm();
    h.recorder.start();
    h.run(2010);
    h.input('on');
    h.run(100);
    h.input('off');
    h.recorder.finish();
    near(h.clip.length, 12);
    assert.equal(h.transport.playing, true);
    assert.equal(h.transport.continuous, false);
    assert.equal(h.commits(), 1);
    h.transport.stop();
}

// Repeated pitches and different inputs/channels keep their independent starts and releases.
{
    const h = setup();
    h.recorder.arm();
    h.recorder.start({ loop: true });
    h.run(2010);
    h.input('on', 'a:0:60');
    h.run(100);
    h.input('on', 'b:1:60');
    h.run(100);
    h.input('on', 'a:0:60');
    h.run(50);
    h.recorder.input({ type: 'allOff', prefix: 'a:0:' });
    assert.equal(h.recorder.held.size, 1);
    h.run(100);
    h.input('off', 'b:1:60');
    assert.equal(h.clip.notes.length, 3);
    near(h.clip.notes[0].length, 0.4);
    near(h.clip.notes[1].length, 0.1);
    near(h.clip.notes[2].length, 0.5);
    h.transport.stop();
}

// Cancelling a count-in does not record; invalid clip/start choices are explicit.
{
    const h = setup();
    h.recorder.arm();
    assert.equal(h.recorder.start(), false, 'the playhead is outside the clip');
    assert.match(h.errors.at(-1), /inside the selected clip/);
    h.recorder.start({ loop: true });
    h.run(500);
    h.input('on');
    h.transport.stop();
    assert.equal(h.clip.notes.length, 0);
    assert.equal(h.recorder.armed, false);
    const auto = addAutoClip(h.song);
    h.song.selected = auto.id;
    h.recorder.arm();
    assert.equal(h.recorder.armed, false);
    assert.match(h.errors.at(-1), /Select a MIDI clip/);
}

// Changing selection or seeking ends the take and keeps its already played duration.
for (const action of ['selection', 'seek']) {
    const h = setup();
    h.recorder.arm();
    h.recorder.start({ loop: true });
    h.run(2010);
    h.input('on');
    h.run(100);
    if (action === 'selection') h.song.selected = addClip(h.song).id;
    else h.transport.seek(4);
    h.recorder.update();
    assert.equal(h.recorder.armed, false);
    near(h.clip.notes[0].length, 0.2);
    h.transport.stop();
}

// The facade interpolates event timestamps against audio time, not UI frame arrival time.
{
    const song = emptySong();
    addClip(song, { length: 4 });
    let audioTime = 10;
    const tr = new AudioTransport({
        getSong: () => song, getBpm: () => 120, getTarget: () => null, now: () => 20000,
    }, { dsp: { post() {} }, sync: async () => {}, onError: (e) => { throw e; }, audioTime: () => audioTime });
    tr.play({ countIn: { beats: 4, beat: 1 } });
    assert.equal(tr.recordingTime(), null, 'a pending start has no recording clock');
    tr.receive({ revision: tr.revision, playing: true, clipId: null, pos: 0, elapsed: -0.5, time: 10, bpm: 120 });
    audioTime = 10.3;
    near(tr.recordingTime(), 0.1);
    near(tr.recordingTime(19.9), -0.1, 'an input received 100 ms late retains its original time');
    tr.stop();
    near(tr.elapsed, 0.1);
    assert.equal(tr.recordingTime(), null);
}

// The count-in is a short sine blip, with the specified pitches, stereo and a rapid fade.
{
    let time = 0;
    const playback = new Playback({}, () => time);
    for (const [beat, hz] of [[0, 880], [1, 440]]) {
        playback.transport.onCountBeat(beat);
        const l = new Float32Array(4800), r = new Float32Array(4800);
        playback.renderCountIn(l, r, 48000);
        assert.deepEqual(l, r);
        for (const i of [25, 100, 1000, 4000]) {
            const t = i / 48000;
            const expected = 0.2 * Math.min(1, t / 0.002) * (1 - t / 0.1) * Math.exp(-t * 55) * Math.sin(2 * Math.PI * hz * t);
            near(l[i], expected);
        }
        const peak = (from, to) => Math.max(...l.slice(from, to).map(Math.abs));
        assert.ok(peak(0, 960) > 10 * peak(3840, 4800), 'the tail decays quickly');
        time += 0.1;
        l.fill(0); r.fill(0);
        playback.renderCountIn(l, r, 48000);
        assert.ok(l.every((v) => v === 0), 'the blip ends within 100 ms');
    }
}

// The producer never overwrites unread frames; a full queue ends the take explicitly.
{
    const settings = createRecordingBuffer(8, 2);
    const producer = new RecordingBuffer(settings), consumer = new RecordingBuffer(settings);
    const input = (l, r) => [Float32Array.from(l), Float32Array.from(r)];
    const output = [new Float32Array(2), new Float32Array(2)];
    assert.equal(producer.write(input([1, 2, 3], [4, 5, 6])), true);
    assert.equal(consumer.read(output), 2);
    assert.deepEqual([...output[0]], [1, 2]);
    assert.deepEqual([...output[1]], [4, 5]);
    assert.equal(producer.write(input([7, 8, 9, 10, 11], [12, 13, 14, 15, 16])), true);
    const rest = [new Float32Array(6), new Float32Array(6)];
    assert.equal(consumer.read(rest), 6);
    assert.deepEqual([...rest[0]], [3, 7, 8, 9, 10, 11]);
    assert.deepEqual([...rest[1]], [6, 12, 13, 14, 15, 16]);
    assert.equal(producer.write(input([1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 7])), true);
    assert.equal(producer.write(input([8], [8])), false);
    assert.equal(consumer.state, RECORDING_OVERRUN);
    producer.stop();
    assert.equal(consumer.state, RECORDING_OVERRUN, 'stop does not hide an overrun');
    assert.equal(consumer.read(rest), 6, 'existing frames remain available after an overrun');
    const stopped = new RecordingBuffer(createRecordingBuffer(4, 1));
    stopped.stop();
    assert.equal(stopped.state, RECORDING_STOPPED);
    assert.equal(stopped.write([Float32Array.of(1)]), false);
}

// The recording writer uses bounded chunks and produces ordinary 24-bit WAV on disk.
{
    const dir = mkdtempSync(join(tmpdir(), 'philsynth-recording-test-'));
    const path = join(dir, 'take.wav');
    let fd;
    const access = (fd) => ({
        getSize: () => fstatSync(fd).size,
        read: (bytes, { at }) => readSync(fd, bytes, 0, bytes.length, at),
        write: (bytes, { at }) => writeSync(fd, bytes, 0, bytes.length, at),
        truncate: (size) => ftruncateSync(fd, size),
        flush: () => fsyncSync(fd),
        close: () => closeSync(fd),
    });
    try {
        fd = openSync(path, 'w+');
        const writer = createRecordingFile(access(fd), { sampleRate: 48000, channels: 2 });
        assert.throws(() => writer.append([new Float32Array(2)]), /Invalid recording chunk/);
        assert.throws(() => writer.append([new Float32Array(MAX_RECORDING_CHUNK_FRAMES + 1), new Float32Array(MAX_RECORDING_CHUNK_FRAMES + 1)]), /Invalid recording chunk/);
        assert.throws(() => writer.append([Float32Array.of(NaN), Float32Array.of(0)]), /invalid audio/);
        writer.append([Float32Array.of(-1, 0.5), Float32Array.of(1, -0.5)]);
        writer.checkpoint();
        writer.append([Float32Array.of(0.25), Float32Array.of(-0.25)]);
        assert.deepEqual(writer.finish(), { sampleRate: 48000, channels: 2, frames: 3 });
        fd = undefined;
        const data = readFileSync(path);
        const audio = parseWav(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        assert.equal(audio.rate, 48000);
        assert.equal(audio.channels.length, 2);
        for (const [actual, expected] of [[audio.channels[0], [-1, 0.5, 0.25]], [audio.channels[1], [1, -0.5, -0.25]]]) {
            expected.forEach((value, i) => assert.ok(Math.abs(actual[i] - value) < 2e-7));
        }

        fd = openSync(path, 'r+');
        const file = access(fd);
        const peaks = readRecordingPeaks(file, 0, 3, 6);
        assert.deepEqual([...peaks[0].slice(0, 4)], [-1, -1, -1, -1]);
        assert.ok(Math.abs(peaks[1][10] + 0.25) < 2e-7);
        assert.throws(() => readRecordingPeaks(file, 0, 4, 3), /Invalid waveform range/);
        assert.throws(() => createRecordingFile(file, { sampleRate: 48000, channels: 2 }), /must be empty/);
        // Simulate a crash after a partially written stereo frame and stale WAV size fields.
        const stale = new Uint8Array(4);
        file.write(stale, { at: 40 });
        file.write(Uint8Array.of(1, 2), { at: file.getSize() });
        assert.deepEqual(recoverRecordingFile(file), { sampleRate: 48000, channels: 2, frames: 3 });
        assert.equal(file.getSize(), 44 + 3 * 6);
        file.close();
        fd = undefined;
        const recovered = readFileSync(path);
        assert.equal(recovered.readUInt32LE(40), 18);
        assert.equal(recovered.readUInt32LE(4), recovered.length - 8);
    } finally {
        if (fd !== undefined) closeSync(fd);
        unlinkSync(path);
        rmdirSync(dir);
    }
}

console.log('Recording and count-in tests passed');
