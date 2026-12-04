import assert from 'node:assert/strict';
import { emptySong, addClip, addAutoClip, removeClip, notesSounding, setRestart, normalizeSong, setLaneMute, setLaneSolo, LANE_H } from '../src/song.js';
import { Transport } from '../src/transport.js';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
const note = (pitch, start = 0, length = 1) => ({ pitch, start, length, vel: 0.7 });

function setup() {
    const song = emptySong();
    const selected = addClip(song, { start: 4.25, length: 0.5, target: 1 });
    selected.notes.push(note(60, 0, 1), note(64, 0.25, 0.1), note(67, 0.5), note(69, -0.25));
    const other = addClip(song, { start: 4.25, length: 1, target: 2, y: LANE_H });
    other.notes.push(note(80));
    const first = addClip(song, { start: 0, length: 1, target: 3 });
    first.notes.push(note(48));
    song.selected = selected.id;
    let now = 0;
    let starts = 0;
    let stops = 0;
    const events = [];
    const targets = new Map([1, 2, 3].map((target) => [target, {
        noteOn(id, pitch, vel) { events.push({ type: 'on', target, id, pitch, vel }); },
        noteOff(id) { events.push({ type: 'off', target, id }); },
    }]));
    const transport = new Transport({
        getSong: () => song, getBpm: () => 120, getTarget: (id) => targets.get(id),
        now: () => now, ticker: () => ({ start() { starts++; }, stop() { stops++; } }),
    });
    const tick = (ms) => { now += ms; transport.tick(); };
    const run = (ms) => { for (let left = ms; left > 0; left -= 5) tick(Math.min(left, 5)); };
    return { song, selected, other, transport, events, tick, run, starts: () => starts, stops: () => stops };
}

// Metronome uses the musical meter, not grid-line visibility, and follows playback loops.
{
    const { song, transport, run } = setup();
    song.clips.forEach(c => { c.start = 0; c.length = 5.5; });
    song.sigs = [{ at: 0, num: 3, den: 8, gridBeats: [false, false, false] }, { at: 1.5, num: 2, den: 4 }];
    const beats = [];
    transport.onBeat = (bar, t) => beats.push([bar, t]);
    transport.play({ fromStart: true });
    run(100);
    assert.deepEqual(beats, [], 'metronome is off by default');
    transport.stop();
    transport.setMetronome(true);
    transport.play({ fromStart: true });
    run(2510);
    assert.deepEqual(beats, [[true, 0], [false, 0.5], [false, 1], [true, 1.5], [false, 2.5], [true, 3.5], [false, 4.5]],
        'meter changes set beat spacing and bar accents, even with hidden grid beats');
    transport.setMetronome(false);
    const count = beats.length;
    run(1000);
    assert.equal(beats.length, count, 'disabling during playback stops clicks');
    transport.stop();
    assert.equal(transport.metronome, false);
    transport.setMetronome(true);
    const clip = song.clips[0];
    clip.start = 1.5; clip.length = 2;
    beats.length = 0;
    transport.playClip(clip.id);
    run(2010);
    assert.deepEqual(beats, [[true, 1.5], [false, 2.5], [true, 1.5], [false, 2.5], [true, 1.5]],
        'clip loops restart the beat grid without duplicate boundary clicks');
    transport.stop();
    assert.equal(transport.metronome, true, 'stopping retains the toggle');
    beats.length = 0;
    const countIn = [];
    transport.onCountBeat = beat => countIn.push(beat);
    transport.start(0, { countIn: { beats: 3, beat: 0.5 } });
    run(760);
    assert.deepEqual(countIn, [0, 1, 2]);
    assert.deepEqual(beats, [[true, 0]], 'count-in does not also trigger metronome beats');
    beats.length = 0;
    transport.seek(2.25);
    run(140);
    assert.deepEqual(beats, [[false, 2.5]], 'seek resumes at the next actual beat, not immediately');
    beats.length = 0;
    transport.bpm = () => 60;
    run(1000);
    assert.deepEqual(beats, [[true, 3.5]], 'tempo changes keep clicks on the musical clock');
    transport.stop();
}

// Slash playback starts at the clip's absolute start, loops its range and plays the other clips
// sounding in that range along with it.
{
    const { selected, transport, events, run } = setup();
    transport.seek(10);
    assert.equal(transport.playClip(selected.id), true);
    assert.equal(transport.clipId, selected.id);
    assert.equal(transport.pos, 4.25);
    run(260);
    near(transport.pos, 4.27);
    assert.deepEqual(events.filter((e) => e.type === 'on').map((e) => e.pitch), [69, 60, 80, 64, 69, 60, 80]);
    assert.ok(events.every((e) => e.target === 1 || e.target === 2));
    const firstOn = events.find((e) => e.type === 'on');
    assert.ok(events.some((e) => e.type === 'off' && e.id === firstOn.id));
    assert.equal(transport.active.length, 3);
    near(transport.active[0].end, 4.75);
    transport.stop();
    assert.equal(transport.playing, false);
    assert.equal(transport.clipId, null);
    assert.equal(transport.active.length, 0);
    transport.stop({ to: 3 });
    assert.equal(transport.pos, 3, 'stop can park the playhead');
    transport.stop();
    assert.equal(transport.pos, 3, 'plain stop keeps the position');
}

// Leaving a clip loop continues the same clock, notes and automation into the rest of the song.
{
    const { song, selected, transport, events, run, starts, stops } = setup();
    const later = addClip(song, { start: 5, length: 1, target: 3 });
    later.notes.push(note(90));
    const auto = addAutoClip(song, { start: 4, length: 2 });
    auto.points.push({ t: 0, v: 0.5, r: 0 });
    const automation = [];
    transport.setAuto = (id, clip) => automation.push([id, clip]);
    transport.playClip(selected.id);
    run(100);
    const before = { pos: transport.pos, elapsed: transport.elapsed, generation: transport.generation, last: transport.last };
    const active = transport.active.map(n => n.id);
    const eventCount = events.length;
    assert.ok(transport.autoActive.size);
    assert.equal(transport.play(), true);
    assert.equal(transport.clipId, null);
    assert.equal(transport.clipSong, null);
    assert.deepEqual({ pos: transport.pos, elapsed: transport.elapsed, generation: transport.generation, last: transport.last }, before);
    assert.deepEqual(transport.active.map(n => n.id), active);
    assert.equal(events.length, eventCount, 'switch does not release or retrigger held notes');
    assert.ok(!automation.some(([id, clip]) => id === auto.id && clip === null), 'automation is not released by the switch');
    assert.equal(starts(), 1);
    assert.equal(stops(), 0);
    run(300);
    near(transport.pos, 5.05);
    assert.equal(events.filter(e => e.type === 'on' && e.pitch === 60).length, 1, 'former loop does not repeat');
    assert.equal(events.filter(e => e.type === 'on' && e.pitch === 80).length, 1, 'overlapping sustained notes are not retriggered');
    assert.ok(events.some(e => e.type === 'on' && e.pitch === 90), 'notes beyond the selected clip now play');
    transport.stop();
    transport.playClip(selected.id);
    run(50);
    const generation = transport.generation;
    transport.play({ fromStart: true });
    assert.equal(transport.pos, 0, 'comma still explicitly restarts at the beginning');
    assert.equal(transport.generation, generation + 1);
    transport.stop();
}

// Every loop chases overlapping clips and left-trimmed notes, not just the first pass.
{
    const { song, selected, other, transport, events, run } = setup();
    other.start = 4;
    other.length = 2;
    other.notes = [note(80, 0, 2)];
    const trimmed = selected.notes.find(n => n.pitch === 69);
    trimmed.vels = [{ t: 0.5, v: 0.3, r: 0 }];
    const expectedVelocity = 0.5; // halfway from 0.7 to 0.3 at the trimmed clip start
    transport.playClip(selected.id);
    run(760); // initial pass plus three 250 ms wraps
    for (const pitch of [69, 60, 80]) {
        const ons = events.filter(e => e.type === 'on' && e.pitch === pitch);
        assert.equal(ons.length, 4, `pitch ${pitch} retriggers exactly once on every pass`);
        if (pitch === 69) ons.forEach(e => near(e.vel, expectedVelocity));
        for (const on of ons.slice(0, -1)) {
            assert.equal(events.filter(e => e.type === 'off' && e.id === on.id).length, 1, 'old voices released at each wrap');
        }
    }
    assert.equal(transport.active.length, 3, 'no accumulated chased voices');
    transport.stop();
    transport.chase = false;
    events.length = 0;
    transport.playClip(selected.id);
    run(510);
    assert.ok(!events.some(e => e.type === 'on' && [69, 80].includes(e.pitch)), 'chase-off remains respected on every pass');
    assert.equal(events.filter(e => e.type === 'on' && e.pitch === 60).length, 3, 'normal boundary notes still retrigger once');
    transport.stop();
    assert.equal(notesSounding(song, selected.start).find(e => e.note === trimmed).start, 4, 'chased note keeps its original onset for curve evaluation');
}

// soundingAt: the notes heard at a position (keyboard display), by playing clip, skipping muted lanes
{
    const { song, selected, other, transport } = setup();
    assert.deepEqual(transport.soundingAt(4.3), [], 'stopped: nothing sounds');
    transport.seek(4.3);
    transport.play();
    const pitches = () => transport.soundingAt(4.3).map((n) => [n.clip, n.note.pitch]);
    assert.deepEqual(pitches(), [[selected, 60], [other, 80]], 'every playing clip');
    assert.deepEqual(transport.soundingAt(4.25).map((n) => n.note.pitch), [60, 80], 'a note sounds from its start');
    setLaneMute(song, 1, true);
    assert.deepEqual(pitches(), [[selected, 60]], 'muted lane stays dark');
    transport.stop();
}

// Muted lanes are silent in song and clip playback, the auditioned clip included; muting a lane
// while playing cuts its notes.
{
    const { song, selected, other, transport, events, run } = setup();
    setLaneMute(song, 1, true);
    transport.playClip(selected.id);
    run(260);
    assert.ok(events.length && events.every((e) => e.target === 1), 'the muted lane stays silent');
    transport.stop();
    events.length = 0;
    setLaneMute(song, 0, true); // the auditioned clip's own lane
    transport.playClip(selected.id);
    run(260);
    assert.equal(transport.playing, true, 'the range still loops');
    assert.deepEqual(events, [], 'a muted auditioned clip is silent');
    transport.stop();
    events.length = 0;
    transport.seek(0);
    transport.play();
    run(2400);
    assert.ok(events.every((e) => e.target === 3), 'song playback skips muted lanes');
    transport.stop();
    setLaneMute(song, 0, false);
    setLaneMute(song, 1, false);
    events.length = 0;
    transport.seek(other.start);
    transport.play();
    run(20);
    const on = events.find((e) => e.type === 'on' && e.target === 2);
    assert.ok(on);
    setLaneMute(song, 1, true);
    run(5);
    assert.ok(events.some((e) => e.type === 'off' && e.id === on.id), 'muting cuts sounding notes');
    assert.ok(transport.active.every((n) => n.clip !== other));
    transport.stop();
}

// Solo: while any lane is soloed only soloed lanes play (in song and clip playback); mute wins.
{
    const { song, selected, transport, events, run } = setup();
    setLaneSolo(song, 1, true); // the other clip's lane
    transport.playClip(selected.id);
    run(260);
    assert.ok(events.length && events.every((e) => e.target === 2), 'only the soloed lane sounds');
    transport.stop();
    events.length = 0;
    setLaneSolo(song, 0, true);
    transport.playClip(selected.id);
    run(260);
    assert.deepEqual([...new Set(events.map((e) => e.target))].sort(), [1, 2], 'two soloed lanes');
    transport.stop();
    events.length = 0;
    setLaneMute(song, 1, true);
    transport.playClip(selected.id);
    run(260);
    assert.ok(events.length && events.every((e) => e.target === 1), 'mute wins over solo');
    transport.stop();
    setLaneMute(song, 1, false);
    setLaneSolo(song, 0, false);
    setLaneSolo(song, 1, false);
    events.length = 0;
    transport.playClip(selected.id);
    run(260);
    assert.deepEqual([...new Set(events.map((e) => e.target))].sort(), [1, 2], 'no solo: everything plays');
    transport.stop();
    assert.deepEqual(normalizeSong({ solos: [2, 0, 2, -3, 'x'] }).solos, [0, 2]);
}

// Restarting the selected clip releases existing notes and retriggers the first note.
{
    const { selected, transport, events, run } = setup();
    transport.playClip(selected.id);
    run(100);
    const firstId = transport.active[0].id;
    transport.playClip(selected.id);
    assert.equal(transport.pos, selected.start);
    assert.ok(events.some((e) => e.type === 'off' && e.id === firstId));
    run(5);
    assert.notEqual(transport.active[0].id, firstId);
    transport.stop();
}

// Period resumes song playback and exits clip-only mode without stopping an already playing song.
{
    const { selected, transport, events, run, starts } = setup();
    transport.playClip(selected.id);
    run(5);
    transport.seek(selected.start);
    assert.ok(transport.play());
    assert.equal(transport.clipId, null);
    assert.equal(transport.pos, selected.start);
    run(5);
    assert.deepEqual(events.filter((e) => e.type === 'on').slice(-2).map((e) => e.pitch), [60, 80]);
    const before = { pos: transport.pos, starts: starts(), active: [...transport.active] };
    assert.ok(transport.play());
    assert.equal(transport.pos, before.pos);
    assert.equal(starts(), before.starts);
    assert.deepEqual(transport.active, before.active);
    transport.stop();
    const stoppedAt = transport.pos;
    assert.ok(transport.play());
    assert.equal(transport.pos, stoppedAt);
    transport.stop();
}

// Comma always starts the whole song at zero, even during clip or song playback.
{
    const { selected, transport, events, run } = setup();
    transport.playClip(selected.id);
    run(5);
    const activeId = transport.active[0].id;
    assert.ok(transport.play({ fromStart: true }));
    assert.equal(transport.pos, 0);
    assert.equal(transport.clipId, null);
    assert.ok(events.some((e) => e.type === 'off' && e.id === activeId));
    run(100);
    assert.equal(events.filter((e) => e.type === 'on').at(-1).pitch, 48);
    assert.ok(transport.play({ fromStart: true }));
    assert.equal(transport.pos, 0);
    run(5);
    assert.equal(events.filter((e) => e.type === 'on').at(-1).pitch, 48);
    transport.stop();
}

// Selection changes take effect at the loop boundary, keeping the elapsed remainder of the tick.
{
    const { song, selected, other, transport, events, run } = setup();
    other.start = 10;
    transport.playClip(selected.id);
    run(100);
    const activeId = transport.active[0].id;
    song.selected = other.id;
    run(140);
    assert.equal(transport.clipId, selected.id);
    assert.ok(!events.some((e) => e.pitch === 80));
    run(20);
    assert.equal(transport.clipId, other.id);
    near(transport.pos, 10.02);
    assert.ok(events.some((e) => e.type === 'off' && e.id === activeId));
    assert.equal(events.filter((e) => e.type === 'on').at(-1).pitch, 80);
    run(500);
    assert.equal(transport.clipId, other.id);
    near(transport.pos, 10.02);
    transport.stop();
}

// The latest selection wins; clearing/deleting it keeps the current loop, and selecting it cancels a switch.
{
    const { song, selected, other, transport, run } = setup();
    transport.playClip(selected.id);
    song.selected = other.id;
    run(100);
    song.selected = selected.id;
    run(160);
    assert.equal(transport.clipId, selected.id);
    song.selected = null;
    run(250);
    assert.equal(transport.clipId, selected.id);
    song.selected = other.id;
    removeClip(song, other.id);
    run(250);
    assert.equal(transport.clipId, selected.id);
    assert.equal(transport.playing, true);
    transport.stop();
}

// Switching backwards also chases overlapping notes at the new start, without duplicate first notes.
{
    const { song, selected, other, transport, events, run } = setup();
    other.start = 2;
    selected.start = 8;
    selected.length = 0.5;
    const overlap = addClip(song, { start: 1, length: 3, target: 3 });
    overlap.notes.push(note(50, 0, 3));
    song.selected = selected.id;
    transport.playClip(selected.id);
    run(100);
    song.selected = other.id;
    run(160);
    near(transport.pos, 2.02);
    assert.equal(transport.loopClip(), other);
    assert.deepEqual(events.filter((e) => e.type === 'on').slice(-2).map((e) => e.pitch), [50, 80]);
    assert.equal(events.filter((e) => e.type === 'on' && e.pitch === 80).length, 1);
    transport.stop();
}

// Only the latest selection is followed, including automation clips; old automation is released.
{
    const { song, selected, other, transport, run } = setup();
    const auto = addAutoClip(song, { start: 10, length: 1, target: 1, controller: 2 });
    auto.points.push({ t: 0, v: 0.3, r: 0 });
    const calls = [];
    transport.setAuto = (id, clip, v) => calls.push({ id, clip, v });
    song.selected = selected.id;
    transport.playClip(selected.id);
    run(100);
    song.selected = other.id;
    run(100);
    song.selected = auto.id;
    run(60);
    assert.equal(transport.loopClip(), auto);
    near(transport.pos, 10.02);
    assert.equal(calls.at(-1).clip, auto);
    song.selected = selected.id;
    run(500);
    assert.equal(transport.loopClip(), selected);
    near(transport.pos, 4.27);
    assert.deepEqual(calls.at(-1), { id: auto.id, clip: null, v: null });
    assert.equal(transport.autoActive.size, 0);
    transport.stop();
}

// A switch to a sub-tick clip stays bounded even when the remaining tick covers many loops.
{
    const { song, selected, other, transport, tick, events } = setup();
    other.start = -2;
    other.length = 0.001;
    transport.playClip(selected.id);
    tick(200);
    song.selected = other.id;
    tick(200);
    assert.equal(transport.loopClip(), other);
    assert.ok(transport.pos >= other.start && transport.pos < other.start + other.length);
    assert.ok(events.filter((e) => e.type === 'on' && e.pitch === 80).length <= 4);
    transport.stop();
    assert.equal(events.filter((e) => e.type === 'on').length, events.filter((e) => e.type === 'off').length);
}

// Seeking stays within the clip; moving/shrinking/deleting the looped clip cannot leak playback.
{
    const { song, selected, transport, run } = setup();
    transport.playClip(selected.id);
    transport.seek(4.4);
    assert.equal(transport.pos, 4.4);
    transport.seek(0);
    assert.equal(transport.pos, 4.25);
    transport.seek(4.75);
    assert.equal(transport.pos, 4.25);
    selected.start = 8;
    run(5);
    near(transport.pos, 8.01);
    transport.seek(8.4);
    selected.length = 0.1;
    run(5);
    assert.ok(transport.pos >= 8 && transport.pos < 8.1);
    removeClip(song, selected.id);
    run(5);
    assert.equal(transport.playing, false);
    assert.equal(transport.clipId, null);
    assert.equal(transport.active.length, 0);
}

// Sub-tick loops are bounded and always wrap into the actual clip, even after a stalled tick.
{
    const { selected, transport, tick, events } = setup();
    selected.length = 0.001;
    selected.notes = [note(60, 0, 1)];
    transport.playClip(selected.id);
    tick(249);
    assert.ok(transport.pos >= selected.start && transport.pos < selected.start + selected.length);
    assert.ok(events.filter((e) => e.type === 'on' && e.target === 1).length <= 5);
    assert.ok(transport.active.filter((n) => n.clip === selected).length <= 1);
    tick(5000);
    assert.ok(transport.pos >= selected.start && transport.pos < selected.start + selected.length);
    transport.stop();
    const ons = events.filter((e) => e.type === 'on');
    assert.equal(new Set(ons.map((e) => e.id)).size, ons.length);
    assert.equal(events.filter((e) => e.type === 'off').length, ons.length);
}

// Missing selection is reported by the caller, not a fallback to whole-song playback.
{
    const { song, transport, stops } = setup();
    assert.equal(transport.playClip(null), false);
    assert.equal(transport.playClip(999), false);
    assert.equal(transport.playing, false);
    transport.play();
    assert.equal(transport.playClip(null), false);
    assert.equal(transport.playing, true);
    assert.equal(transport.clipId, null);
    assert.equal(transport.toggle(), false);
    assert.equal(transport.playing, false);
    assert.equal(transport.toggle(), true);
    song.clips = [];
    assert.equal(transport.play({ fromStart: true }), false);
    assert.equal(transport.playing, false);
    assert.ok(stops() >= 2);
}

// Note chasing: starting or jumping into the middle of a note triggers it for its remaining length.
{
    const song = emptySong();
    const clip = addClip(song, { start: 2, length: 4, target: 1 });
    clip.notes.push(note(60, 0, 2), note(62, 1, 0.5), note(64, 1.5, 4), note(65, 3, 1));
    // 60: 2..4, 62: 3..3.5, 64: 3.5..6 (clipped to the clip end), 65: 5..6
    assert.deepEqual(notesSounding(song, 3.25).map((e) => e.note.pitch), [60, 62]);
    assert.deepEqual(notesSounding(song, 2).map((e) => e.note.pitch), [], 'a note starting exactly at q is not chased');
    assert.deepEqual(notesSounding(song, 4).map((e) => e.note.pitch), [64], 'a note ending exactly at q is not chased');
    near(notesSounding(song, 5.5).find((e) => e.note.pitch === 64).end, 6);
    assert.deepEqual(notesSounding(song, 6).map((e) => e.note.pitch), []);

    let now = 0;
    const events = [];
    const inst = {
        noteOn(id, pitch, vel) { events.push({ type: 'on', id, pitch, vel }); },
        noteOff(id) { events.push({ type: 'off', id }); },
    };
    const transport = new Transport({
        getSong: () => song, getBpm: () => 120, getTarget: (t) => (t === 1 ? inst : null),
        now: () => now, ticker: () => ({ start() {}, stop() {} }),
    });
    const run = (ms) => { for (let left = ms; left > 0; left -= 5) { now += 5; transport.tick(); } };
    const ons = () => events.filter((e) => e.type === 'on').map((e) => e.pitch);

    // play from the middle of notes 60 and 62
    transport.seek(3.25);
    assert.equal(events.length, 0, 'nothing sounds before playback starts');
    transport.play();
    run(5);
    assert.deepEqual(ons(), [60, 62]);
    assert.equal(events.find((e) => e.pitch === 60).vel, 0.7);
    near(transport.active.find((n) => n.end === 4).end, 4);
    run(125); // 3.25 + 0.25 q = 3.5: chased 62 ends, 64 starts
    assert.deepEqual(ons(), [60, 62, 64]);
    const id62 = events.find((e) => e.pitch === 62).id;
    assert.ok(events.some((e) => e.type === 'off' && e.id === id62), 'chased note ends at its normal end');

    // jumping while playing: release everything, then chase at the new position
    events.length = 0;
    transport.seek(5.5);
    assert.equal(events.filter((e) => e.type === 'on').length, 0);
    assert.equal(events.filter((e) => e.type === 'off').length, 2, 'sounding notes released on seek');
    run(5);
    assert.deepEqual(ons(), [64, 65]);
    transport.stop();

    // a note starting exactly at the start position plays once (normal note-on, not chased too)
    events.length = 0;
    transport.seek(3.5);
    transport.play();
    run(5);
    assert.deepEqual(ons(), [60, 64]);
    transport.stop();

    // clip loop mode plays the other clips in its range too; each wrap retriggers their first notes once
    const other = addClip(song, { start: 2, length: 4, target: 1, y: 34 });
    other.notes.push(note(90, 0, 4));
    song.selected = clip.id;
    events.length = 0;
    transport.playClip(clip.id);
    run(5);
    assert.deepEqual(ons(), [60, 90]);
    run(2000); // wraps once (4 q at 120 BPM = 2 s)
    assert.equal(ons().filter((p) => p === 90).length, 2);
    assert.equal(ons().filter((p) => p === 60).length, 2, 'loop restart retriggers the first note once');
    // chasing in clip loop mode includes the other clips
    events.length = 0;
    transport.seek(3);
    run(5);
    assert.ok(ons().includes(90), 'a note of another clip is chased');
    transport.stop();

    // chasing can be switched off
    transport.chase = false;
    events.length = 0;
    removeClip(song, other.id);
    transport.seek(3.25);
    transport.play();
    run(5);
    assert.deepEqual(ons(), []);
    transport.stop();
}

// Automation clips drive their controller only while the playhead is inside them.
{
    const song = emptySong();
    const a = addAutoClip(song, { start: 1, length: 2, target: 5, controller: 2 });
    a.points.push({ t: 0, v: 0, r: 0 }, { t: 2, v: 1, r: 0 });
    const b = addAutoClip(song, { start: 0, length: 4, target: 6 }); // no points: ignored
    const notes = addClip(song, { start: 0, length: 4, target: 1 });
    notes.notes.push(note(60, 0, 4));
    let now = 0;
    const calls = [];
    const transport = new Transport({
        getSong: () => song, getBpm: () => 120, getTarget: () => ({ noteOn() {}, noteOff() {} }),
        setAuto: (id, clip, v) => calls.push({ id, clip, v }),
        now: () => now, ticker: () => ({ start() {}, stop() {} }),
    });
    const run = (ms) => { for (let left = ms; left > 0; left -= 5) { now += 5; transport.tick(); } };
    transport.play({ fromStart: true });
    run(400); // 0.8 quarters: before the clip
    assert.deepEqual(calls, []);
    run(600); // 2 quarters: halfway
    const last = calls.at(-1);
    assert.equal(last.id, a.id);
    assert.equal(last.clip, a);
    assert.ok(Math.abs(last.v - 0.5) < 0.02, `halfway value ${last.v}`);
    assert.ok(calls.every((c) => c.id === a.id && c.clip), 'only the clip with points is applied');
    run(1100); // 4.2 quarters: past the clip -> released once
    const releases = calls.filter((c) => c.clip === null);
    assert.deepEqual(releases.map((c) => c.id), [a.id]);
    assert.ok(calls.filter((c) => c.clip).every((c) => c.v >= 0 && c.v <= 1));
    assert.ok(Math.max(...calls.filter((c) => c.clip).map((c) => c.v)) > 0.95);
    // stop inside the clip releases it
    calls.length = 0;
    transport.seek(1.5);
    transport.play();
    run(50);
    assert.ok(calls.length && calls.at(-1).clip === a);
    transport.stop();
    assert.deepEqual(calls.at(-1), { id: a.id, clip: null, v: null });
    // clip loop mode applies the automation clips in its range too, unless their lane is muted
    calls.length = 0;
    transport.playClip(notes.id);
    run(1500);
    assert.ok(calls.some((c) => c.id === a.id && c.clip === a), 'looping a note clip plays the automation along');
    transport.stop();
    calls.length = 0;
    setLaneMute(song, a.y / LANE_H, true);
    transport.playClip(notes.id);
    run(1500);
    assert.ok(calls.every((c) => c.id !== a.id), 'a muted automation lane is not applied');
    transport.playClip(a.id);
    run(100);
    assert.ok(calls.every((c) => c.id !== a.id), 'a muted auditioned automation clip is not applied');
    transport.stop();
    setLaneMute(song, a.y / LANE_H, false);
    void b;
}

// A note starting together with an automation clip starts on the clip's value: the controller is
// set before the note-on (at playback start, mid-song and after the restart wrap).
{
    const song = emptySong();
    const a0 = addAutoClip(song, { start: 0, length: 1, target: 5 });
    a0.points.push({ t: 0, v: 0.2, r: 0 }, { t: 1, v: 0.2, r: 0 });
    const a2 = addAutoClip(song, { start: 2, length: 1, target: 5 });
    a2.points.push({ t: 0, v: 0.9, r: 0 }, { t: 1, v: 0.9, r: 0 });
    const c = addClip(song, { start: 0, length: 4, target: 1 });
    c.notes.push(note(60, 0, 0.5), note(62, 2, 0.5));
    setRestart(song, 2);
    let now = 0;
    let value = null;
    const heard = [];
    const transport = new Transport({
        getSong: () => song, getBpm: () => 120,
        getTarget: () => ({ noteOn: (id, pitch) => heard.push([pitch, value]), noteOff() {} }),
        setAuto: (id, clip, v) => { if (clip) value = v; },
        now: () => now, ticker: () => ({ start() {}, stop() {} }),
    });
    transport.play({ fromStart: true });
    for (let i = 0; i < 300; i++) { now += 7; transport.tick(); } // 2.1 s: wraps once
    assert.deepEqual(heard, [[60, 0.2], [62, 0.9], [62, 0.9]]);
}

// Velocity curves are followed with noteMod while notes sound; chased notes start on the curve.
{
    const song = emptySong();
    const c = addClip(song, { start: 0, length: 8, target: 1 });
    c.notes.push({ pitch: 60, start: 0, length: 4, vel: 0, vels: [{ t: 4, v: 1, r: 0 }] });
    let now = 0;
    const ev = [];
    const inst = {
        noteOn: (id, pitch, vel) => ev.push({ type: 'on', id, vel }),
        noteMod: (id, pitch, vel) => ev.push({ type: 'mod', id, pitch, vel }),
        noteOff: (id) => ev.push({ type: 'off', id }),
    };
    const transport = new Transport({
        getSong: () => song, getBpm: () => 120, getTarget: () => inst,
        now: () => now, ticker: () => ({ start() {}, stop() {} }),
    });
    const run = (ms) => { for (let left = ms; left > 0; left -= 5) { now += 5; transport.tick(); } };
    transport.play({ fromStart: true });
    run(1000); // 2 quarters
    assert.equal(ev[0].type, 'on');
    assert.equal(ev[0].vel, 0);
    const mods = ev.filter((e) => e.type === 'mod');
    assert.ok(mods.length > 50 && mods.every((m) => m.id === ev[0].id && m.pitch === 60));
    assert.ok(Math.abs(mods.at(-1).vel - 0.5) < 0.01, `halfway ${mods.at(-1).vel}`);
    // live edit while sounding: a flat velocity is applied on the next tick
    c.notes[0].vel = 0.2;
    delete c.notes[0].vels;
    run(5);
    assert.equal(ev.at(-1).vel, 0.2);
    const count = ev.length;
    run(50);
    assert.equal(ev.length, count, 'no messages while the velocity stays the same');
    transport.stop();
    // chasing into the ramp
    c.notes[0].vel = 0;
    c.notes[0].vels = [{ t: 4, v: 1, r: 0 }];
    ev.length = 0;
    transport.seek(3);
    transport.play();
    run(5);
    assert.ok(Math.abs(ev[0].vel - 0.75) < 0.01, `chased at ${ev[0].vel}`);
    transport.stop();
}

// Pitch bends glide with noteMod (plus the pitch offset); chased notes start on the bent pitch.
{
    const song = emptySong();
    const c = addClip(song, { start: 0, length: 8, target: 1 });
    c.notes.push({ pitch: 60, start: 0, length: 4, vel: 0.5, bends: [{ t: 4, d: 4, r: 0 }] });
    let now = 0;
    const ev = [];
    const inst = {
        noteOn: (id, pitch, vel) => ev.push({ type: 'on', id, pitch, vel }),
        noteMod: (id, pitch, vel) => ev.push({ type: 'mod', id, pitch, vel }),
        noteOff: (id) => ev.push({ type: 'off', id }),
    };
    const transport = new Transport({
        getSong: () => song, getBpm: () => 120, getTarget: () => inst, pitchOffset: () => 12,
        now: () => now, ticker: () => ({ start() {}, stop() {} }),
    });
    const run = (ms) => { for (let left = ms; left > 0; left -= 5) { now += 5; transport.tick(); } };
    transport.play({ fromStart: true });
    run(1000); // 2 quarters
    assert.equal(ev[0].pitch, 72);
    const mods = ev.filter((e) => e.type === 'mod');
    assert.ok(mods.length > 50 && mods.every((m) => m.vel === 0.5));
    assert.ok(Math.abs(mods.at(-1).pitch - 74) < 0.02, `halfway ${mods.at(-1).pitch}`);
    // removing the bend while it sounds returns the pitch on the next tick, then stays quiet
    delete c.notes[0].bends;
    run(5);
    assert.equal(ev.at(-1).pitch, 72);
    const count = ev.length;
    run(50);
    assert.equal(ev.length, count);
    transport.stop();
    c.notes[0].bends = [{ t: 4, d: 4, r: 0 }];
    ev.length = 0;
    transport.seek(3);
    transport.play();
    run(5);
    assert.ok(Math.abs(ev[0].pitch - 75) < 0.02, `chased at ${ev[0].pitch}`);
    transport.stop();
}

// Song playback runs from zero to the end of the song; old loop regions are dropped on load.
{
    const { song, transport, run } = setup();
    assert.deepEqual(transport.songBounds(), [0, 8]);
    transport.seek(1);
    assert.equal(transport.play(), true);
    assert.equal(transport.pos, 1, 'plays from the playhead');
    run(1000);
    near(transport.pos, 3);
    transport.stop();
    assert.equal(normalizeSong({ loop: { start: 4, end: 5 } }).loop, undefined);
    assert.equal('loop' in song, false);
}

console.log('transport mode tests passed');

// Ideas (clips above the first lane) are never played by the song; / still auditions the idea itself
// solo: the lane clips sounding at the same time stay silent.
{
    const { song, other, transport, events, run } = setup();
    other.y = -2 * LANE_H; // pitch 80 on target 2, now in idea storage
    transport.play({ fromStart: true });
    run(3000); // 6 quarters at 120 BPM: past every clip
    assert.ok(!events.some((e) => e.type === 'on' && e.target === 2), 'the song skips ideas');
    assert.ok(events.some((e) => e.type === 'on' && e.target === 3), 'lane clips play');
    transport.stop();
    events.length = 0;
    transport.playClip(other.id, song);
    run(200);
    assert.ok(events.some((e) => e.type === 'on' && e.pitch === 80), 'auditioning an idea plays it');
    assert.ok(!events.some((e) => e.type === 'on' && e.target !== 2), 'solo: the lane clips around it stay silent');
    const ideaVoice = transport.active[0].id;
    transport.play();
    run(5);
    near(transport.pos, 4.66);
    assert.ok(events.some(e => e.type === 'off' && e.id === ideaVoice), 'leaving idea audition releases its voice');
    assert.ok(events.some(e => e.type === 'on' && e.pitch === 60), 'song notes are chased when leaving a solo idea');
    transport.stop();
    // a lane clip auditioned with / keeps its neighbours sounding
    other.y = LANE_H;
    events.length = 0;
    transport.playClip(other.id, song);
    run(200);
    assert.ok(events.some((e) => e.type === 'on' && e.target === 1), 'lane clip audition: the others play along');
    transport.stop();
    other.y = -2 * LANE_H;
    const twin = addClip(song, { start: 4.25, length: 1, target: 2, y: -4 * LANE_H });
    twin.notes.push(note(90));
    events.length = 0;
    transport.playClip(other.id, song);
    run(200);
    assert.ok(!events.some((e) => e.pitch === 90), 'other ideas stay silent');
    transport.stop();
}
console.log('idea transport tests passed');

// Restart points wrap song playback; without one playback stops at the song end. Clip loops ignore it.
{
    const { song, selected, transport, events, run } = setup();
    setRestart(song, 4);
    transport.seek(0);
    transport.play();
    run(4100); // the song ends at bar 3 (8 q = 4 s at 120 BPM)
    near(transport.pos, 4.2);
    events.length = 0;
    run(300);
    const ons = events.filter((e) => e.type === 'on').map((e) => e.pitch);
    assert.ok(ons.includes(60) && !ons.includes(48), `wrapped to the restart point, not to zero: ${ons}`);
    near(transport.pos, 4.8);
    transport.stop();
    setRestart(song, 0);
    transport.seek(7.5);
    transport.play();
    run(1000);
    assert.equal(transport.playing, false, 'song playback stops when it reaches the end without a restart point');
    near(transport.pos, 8);
    transport.play();
    near(transport.pos, 0, 'playing again from the end restarts the song');
    transport.stop();
    setRestart(song, 20); // an out-of-range restart point is not used
    transport.seek(7.5);
    transport.play();
    run(1000);
    assert.equal(transport.playing, false);
    near(transport.pos, 8);
    transport.stop();
    setRestart(song, 4);
    transport.playClip(selected.id);
    run(300);
    near(transport.pos, 4.35, 'clip loop mode ignores the restart point');
    transport.stop();
    assert.equal(setRestart(song, 0), null, 'a restart point at zero removes it');
    assert.equal('restart' in song, false);
}
