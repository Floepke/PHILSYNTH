import assert from 'node:assert/strict';
import { MODULE_COLOR_PALETTE } from '../src/modulecolorpalette.js';
import {
    notePitchAt, bendPoints, BEND_MAX,
    snapStep, snapRound, snapFloor, normalizeSong, emptySong, addClip, duplicateClip, removeClip, cloneClip, detachClip, linkedClips, isLinked, isClone, linkSource, LANE_H,
    trimClipStart, stretchClip, loopEnd, notesStarting, isBlack, inPiano, formatPos, noteName, clean,
    meter, barLines, beatLines, barRound, barCeil, barLength, setSig, moveSig, removeSig, normalizeSigs, gridBeatEnabled,
    addAudioClip, isAudio, setAudioClipAsset, addAutoClip, isAuto, autoValue, automationAt, pointIndex,
    notePoints, noteVelAt, groupVelCurve, applyVelCurve, applyVelLine, withVelEnd, velsForLength, canConsolidate, consolidateClips, splitClip,
    clipFileText, parseClipFile, CLIP_FORMAT,
    basePitch, centsOf, withCents, centsLabel, isIdea, ideaY, clipSilent, songEnd, newSong, nearestClip,
} from '../src/song.js';
import { Transport } from '../src/transport.js';
import { songFacts } from '../src/songfacts.js';
import { exportMidi } from '../src/midiexport.js';

{
    const asset = { id: '11111111-1111-4111-8111-111111111111', sampleRate: 48000, channels: 2, frames: 96000, span: 4 };
    const song = emptySong();
    const source = addAudioClip(song, { audio: asset });
    const clone = cloneClip(song, source);
    clone.y = LANE_H;
    assert.ok(isAudio(source));
    assert.equal(clone.audio, source.audio);
    const standalone = duplicateClip(song, source);
    standalone.y = LANE_H * 2;
    assert.notEqual(standalone.audio, source.audio);
    assert.equal(standalone.audio.id, source.audio.id);
    const nextId = '22222222-2222-4222-8222-222222222222';
    setAudioClipAsset(source, nextId);
    assert.equal(clone.audio.id, nextId, 'edits follow linked clones');
    assert.equal(standalone.audio.id, asset.id, 'standalone copy keeps its previous asset');
    const loaded = normalizeSong(JSON.parse(JSON.stringify(song)));
    assert.equal(loaded.clips[0].audio, loaded.clips[1].audio);
    assert.notEqual(loaded.clips[0].audio, loaded.clips[2].audio);
    const original = structuredClone(source);
    trimClipStart(source, 1, original);
    assert.equal(clone.audio.offset, 1);
    stretchClip(source, structuredClone(source), 2);
    assert.deepEqual([clone.audio.span, clone.audio.offset], [8, 2]);
    const split = splitClip(song, standalone, 2);
    assert.equal(split.audio.offset, 2);
    assert.equal(standalone.audio.offset, 0);
    assert.equal(split.audio.id, standalone.audio.id);
    assert.equal(canConsolidate(song, [source, clone]), false);
    assert.equal(exportMidi(song).tracks, 0, 'audio clips do not create MIDI tracks');
    assert.throws(() => clipFileText([source]), /Audio clips cannot yet/);
    assert.throws(() => normalizeSong({ clips: [{ kind: 'audio' }] }), /Invalid audio clip asset/);
}

{
    const song = emptySong();
    setSig(song, 8, 3, 4, [0, 2]);
    setSig(song, 14, 7, 8);
    setSig(song, 21, 4, 4);
    assert.equal(moveSig(song, 0, 4), false, 'initial signature stays at zero');
    assert.equal(moveSig(song, 8, 11), true);
    assert.deepEqual(song.sigs.map(sig => sig.at), [0, 12, 15, 22]);
    assert.deepEqual(song.sigs[1].gridBeats, [0, 2]);
    assert.equal(moveSig(song, 12, -20), true);
    assert.deepEqual(song.sigs.map(sig => sig.at), [0, 4, 16, 23]);
    assert.equal(moveSig(song, 4, 40), true);
    assert.deepEqual(song.sigs.map(sig => sig.at), [0, 40, 43, 46.5], 'later changes stay ordered at whole measures');
}

{
    const song = emptySong();
    const layer = { song, rt: { bpm: 120 } };
    assert.deepEqual(songFacts([layer]), { duration: '00:00:00', notes: 0, measures: 0, averageFrequency: null, topPitches: [] });
    const clip = addClip(song, { start: 0, length: 4 });
    clip.notes.push({ pitch: 69 }, { pitch: 81 });
    cloneClip(song, clip).start = 4;
    const nested = emptySong();
    setSig(nested, 0, 3, 4);
    const idea = addClip(nested, { start: -4, length: 4, y: -LANE_H });
    idea.notes.push({ pitch: 69.25 }, { pitch: 60 });
    addClip(nested, { start: 0, length: 6 });
    const result = songFacts([layer, { song: nested, rt: { bpm: 60 } }]);
    assert.equal(result.duration, '00:00:04');
    assert.equal(result.notes, 6, 'linked occurrences and nested idea notes count once per clip');
    assert.equal(result.measures, 4, 'two 4/4 bars and two 3/4 bars');
    assert.ok(Math.abs(result.averageFrequency - (440 * 2 + 880 * 2 + 440 * 2 ** (0.25 / 12) + 440 * 2 ** (-9 / 12)) / 6) < 1e-8);
    assert.deepEqual(result.topPitches.slice(0, 2).map(({ label, count }) => [label, count]), [['A4', 2], ['A5', 2]]);
    assert.equal(result.topPitches.at(-1).label, 'A4 (+25 ct)');
    clip.length = 7200;
    layer.rt.bpm = 60;
    assert.equal(songFacts([layer]).duration, '02:00:00');
    const many = emptySong();
    const pitches = addClip(many, { length: 4 });
    pitches.notes = [65, 64, 63, 62, 61, 60].map((pitch) => ({ pitch }));
    assert.deepEqual(songFacts([{ song: many, rt: { bpm: 120 } }]).topPitches.map((x) => x.pitch), [60, 61, 62, 63, 64]);
}

// ---- snap grid: base note value ÷ divider ----
assert.equal(snapStep({ base: 4, div: 1 }), 1);
assert.equal(snapStep({ base: 16, div: 1 }), 0.25);
assert.equal(snapStep({ base: 8, div: 3 }), 1 / 6); // eighth triplets
assert.equal(snapStep({ base: 1, div: 1 }), 4); // whole note
assert.equal(snapStep({ base: 2, div: 1 }), 2); // half note
assert.equal(snapStep({ base: 1, div: 3 }), 4 / 3); // whole-note triplets
assert.equal(snapRound(0.34, 1 / 3), 0.333333333);
assert.equal(snapRound(0.7, 1 / 3), 0.666666667);
assert.equal(snapFloor(0.99, 0.25), 0.75);
assert.equal(snapFloor(0.75, 0.25), 0.75);
assert.equal(snapFloor(3 * (1 / 3), 1 / 3), 1); // no float-noise step back
assert.equal(snapRound(0.1 + 0.2, 0.1), 0.3);

// ---- keys ----
assert.deepEqual([60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71].map(isBlack),
    [false, true, false, true, false, false, true, false, true, false, true, false]);
assert.ok(inPiano(21) && inPiano(108) && !inPiano(20) && !inPiano(109));
assert.equal(noteName(60), 'C4');
assert.equal(noteName(21), 'A0');

// ---- normalize ----
const n = normalizeSong({
    snap: { base: 7, div: 0 },
    clips: [
        { id: 3, start: -2, length: 2, y: 10, target: 1, notes: [{ pitch: 60.5, start: 0, length: 1 }, { pitch: 'x' }, { pitch: 200, start: 0, length: 1, vel: 5 }] },
        { id: 3, start: 4 }, // duplicate id gets a new one
    ],
    selected: 3,
});
assert.deepEqual(n.snap, { base: 16, div: 1 });
assert.deepEqual(normalizeSong({ snap: { base: 1, div: 3 } }).snap, { base: 1, div: 3 }, 'whole-note base is kept');
assert.equal(normalizeSong({ snap: { base: 2 } }).snap.base, 2, 'half-note base is kept');
assert.equal(n.clips[0].start, -2, 'clips may be parked before zero');
assert.equal(n.clips[0].y, 0, 'y snaps to a lane');
assert.equal(n.clips[0].notes.length, 2);
assert.equal(n.clips[0].notes[0].pitch, 60.5);
assert.equal(n.clips[0].notes[0].vel, 0.8);
assert.equal(n.clips[0].notes[1].pitch, 127);
assert.equal(n.clips[0].notes[1].vel, 1);
assert.equal(n.clips[1].id, 4);
assert.equal(n.clips[1].length, 4);
assert.equal(n.nextId, 5);
assert.equal(n.selected, 3);
assert.deepEqual(normalizeSong(null), emptySong());
assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(n))), n); // save/load round trip

// Editor cameras live on individual clips, including imported and linked clips.
{
    const song = emptySong();
    const midi = addClip(song);
    const auto = addAutoClip(song);
    midi.editorView = { sy: 320, ppq: 96, hx: 70, hz: 3, velW: 100 };
    auto.editorView = { sy: 180, ppq: 64 };
    const loaded = normalizeSong(JSON.parse(JSON.stringify(song)));
    assert.deepEqual(loaded.clips.map((c) => c.editorView), [midi.editorView, auto.editorView]);
    const imported = parseClipFile(clipFileText([midi, auto]));
    assert.deepEqual(imported.map((c) => c.editorView), [midi.editorView, auto.editorView]);
    const clone = cloneClip(song, midi);
    clone.editorView = { ...clone.editorView, sy: 999 };
    assert.equal(midi.editorView.sy, 320, 'linked clips keep independent cameras');
    const invalid = normalizeSong({ clips: [
        { editorView: { sy: Infinity, ppq: '96', hx: NaN, other: 12 } },
        { kind: 'auto', editorView: { sy: -128, ppq: 48, hx: 99 } },
        {},
    ] });
    assert.equal('editorView' in invalid.clips[0], false);
    assert.deepEqual(invalid.clips[1].editorView, { sy: -128, ppq: 48 });
    assert.equal('editorView' in invalid.clips[2], false, 'older clips need no migration');
}

// ---- clip editing ----
{
    const song = emptySong();
    const midi = addClip(song);
    const auto = addAutoClip(song);
    assert.ok(MODULE_COLOR_PALETTE.includes(midi.color), 'new MIDI clips get a palette color');
    assert.ok(MODULE_COLOR_PALETTE.includes(auto.color), 'new automation clips get a palette color');
    const freshClone = cloneClip(song, midi);
    assert.equal(freshClone.color, midi.color, 'cloning preserves the assigned random color');
    removeClip(song, freshClone.id);
    midi.color = '#a1b2c3';
    auto.color = '#123456';
    const clone = cloneClip(song, midi);
    const duplicate = duplicateClip(song, auto);
    assert.equal(clone.color, midi.color);
    assert.equal(duplicate.color, auto.color);
    const loaded = normalizeSong(JSON.parse(JSON.stringify(song)));
    assert.deepEqual(loaded.clips.map(c => c.color), song.clips.map(c => c.color));
    const legacy = structuredClone(song);
    legacy.clips.find(c => c.id === clone.id).color = '#abcdef';
    legacy.clips.reverse();
    const migrated = normalizeSong(legacy);
    assert.equal(migrated.clips.find(c => c.id === clone.id).color, midi.color,
        'linked colors follow the source on load even if the clone appears first');
    const autoClone = cloneClip(song, auto);
    autoClone.color = '#abcdef';
    assert.equal(normalizeSong(song).clips.find(c => c.id === autoClone.id).color, auto.color,
        'automation clones follow the source color too');
    detachClip(song, clone);
    clone.color = '#abcdef';
    assert.equal(midi.color, '#a1b2c3', 'detached clips have independent colors');
    assert.deepEqual(parseClipFile(clipFileText([midi, auto])).map(c => c.color), [midi.color, auto.color]);
    assert.deepEqual(normalizeSong({ clips: [{}, { color: 'red' }, { color: ' #AABBCC ' }] }).clips.map(c => c.color),
        [null, null, '#aabbcc'], 'older and invalid colors inherit; valid codes normalize');
}

const s = emptySong();
const a = addClip(s, { start: 4, length: 4, target: 2 });
a.notes.push({ pitch: 60, start: 1, length: 1, vel: 0.8 });
const b = duplicateClip(s, a);
assert.notEqual(b.id, a.id);
assert.notEqual(b.notes, a.notes);
b.notes[0].pitch = 61;
assert.equal(a.notes[0].pitch, 60);
const orig = structuredClone(a);
trimClipStart(a, 4.5, orig); // notes keep their song position
assert.equal(a.start, 4.5);
assert.equal(a.length, 3.5);
assert.equal(a.start + a.notes[0].start, 5);
assert.ok(removeClip(s, b.id));
assert.equal(s.clips.length, 1);

// time stretch scales note times, lengths and their curves; the original is untouched
{
    const c = { notes: [{ pitch: 60, start: 1, length: 0.5, vel: 1, vels: [{ t: 0.25, v: 0.5, r: 0 }], bends: [{ t: 0.5, d: 2, r: 0 }] }], points: [{ t: 3, v: 1, r: 0 }] };
    const o = structuredClone(c);
    stretchClip(c, o, 2);
    assert.deepEqual([c.notes[0].start, c.notes[0].length, c.notes[0].vels[0].t, c.notes[0].bends[0].t, c.points[0].t], [2, 1, 0.5, 1, 6]);
    stretchClip(c, o, 0.5); // always from the original: no accumulated rounding
    assert.deepEqual([c.notes[0].start, c.notes[0].length, c.notes[0].vels[0].t], [0.5, 0.25, 0.125]);
    assert.equal(o.notes[0].vels[0].t, 0.25, 'curves are replaced, not edited in place');
}

// ---- events ----
const song = emptySong();
const c1 = addClip(song, { start: 0, length: 2, target: 1 });
c1.notes.push(
    { pitch: 60, start: 0, length: 1, vel: 1 },
    { pitch: 64, start: 1.5, length: 4, vel: 1 }, // cut at the clip end
    { pitch: 67, start: 2, length: 1, vel: 1 }, // starts at the clip end: never plays
    { pitch: 69, start: -1, length: 1, vel: 1 }, // trimmed away
);
const c2 = addClip(song, { start: 4, length: 1.5, target: 2 });
c2.notes.push({ pitch: 72, start: 0.5, length: 0.5, vel: 0.5 });
assert.equal(loopEnd(song), 8); // 5.5 rounded up to two bars
assert.deepEqual(notesStarting(song, 0, 10).map((e) => [e.note.pitch, e.start, e.end]), [[60, 0, 1], [64, 1.5, 2], [72, 4.5, 5]]);
assert.deepEqual(notesStarting(song, 0, 1.5).map((e) => e.note.pitch), [60]);
assert.equal(formatPos(0), '1.1.00');
assert.equal(formatPos(5.5), '2.2.50');

// ---- transport ----
const log = [];
const synth = (name) => ({
    noteOn: (id, p, v) => log.push(['on', name, p, v, id]),
    noteOff: (id) => log.push(['off', name, id]),
});
const targets = { 1: synth('A'), 2: synth('B') };
let now = 0;
const ticker = () => ({ start() {}, stop() {} });
const states = [];
const run = (ms) => { while (now < ms) { now = Math.min(ms, now + 5); t.tick(); } };
const t = new Transport({ getSong: () => song, getBpm: () => 60, getTarget: (id) => targets[id] ?? null, now: () => now, ticker, onState: (x) => states.push(x.playing) });
assert.ok(t.play());
run(1);
assert.deepEqual(log.map((l) => l.slice(0, 3)), [['on', 'A', 60]]); // the note at the start position
run(1005); // 1 quarter at 60 BPM
assert.ok(Math.abs(t.pos - 1.005) < 1e-9);
assert.deepEqual(log.slice(1).map((l) => l.slice(0, 2)), [['off', 'A']]);
run(1600);
assert.deepEqual(log.at(-1).slice(0, 3), ['on', 'A', 64]);
run(2010);
assert.deepEqual(log.at(-1).slice(0, 2), ['off', 'A']); // cut at the clip end
run(4610);
assert.deepEqual(log.at(-1).slice(0, 4), ['on', 'B', 72, 0.5]);
log.length = 0;
run(4900); run(5100);
assert.deepEqual(log.map((l) => l[0]), ['off']);
// without a restart marker, playback stops at bar 3 (8 quarters)
log.length = 0;
run(8050);
assert.equal(t.pos, 8);
assert.equal(t.playing, false);
assert.deepEqual(log, []);
assert.deepEqual(states, [true, false]);
// playing again starts from zero
assert.ok(t.play());
run(8100);
assert.ok(Math.abs(t.pos - 0.05) < 1e-9);
assert.deepEqual(log.map((l) => l.slice(0, 3)), [['on', 'A', 60]]);
// stop releases sounding notes
log.length = 0;
t.stop();
assert.deepEqual(log.map((l) => l[0]), ['off']);
assert.deepEqual(states, [true, false, true, false]);
// a missing target is skipped; an empty song does not play
c1.target = 99;
t.seek(0); log.length = 0; t.play(); t.stop();
assert.equal(log.length, 0);
assert.equal(new Transport({ getSong: emptySong, getBpm: () => 120, getTarget: () => null, ticker }).play(), false);
// note ids are unique even for the same pitch
c1.target = 1;
t.seek(0); log.length = 0; t.play(); run(now + 8100);
t.play(); run(now + 8100);
const ids = log.filter((l) => l[0] === 'on').map((l) => l[4]);
assert.equal(log.filter((l) => l[0] === 'on' && l[2] === 60).length, 2);
assert.equal(new Set(ids).size, ids.length);
t.stop();

// snapped triplet edges stay free of float noise
{
    const st = snapStep({ base: 4, div: 3 });
    assert.equal(clean(snapRound(11.6, st) - 5), 6.666666667);
    const c = { start: 0, length: 8, notes: [{ pitch: 60, start: 1, length: 1, vel: 0.8 }] };
    trimClipStart(c, snapRound(1.3, st), structuredClone(c));
    assert.equal(c.length, 6.666666667);
}

// time signatures
{
    const song = emptySong();
    assert.deepEqual(song.sigs, [{ at: 0, num: 4, den: 4, gridBeats: [0, 1, 2, 3] }]);
    assert.deepEqual(barLines(song, 0, 8).map((b) => b.t), [0, 4, 8]);
    assert.deepEqual(beatLines(song, 0, 4), [1, 2, 3]);
    assert.ok(setSig(song, 8, 7, 8)); // bars 3.. are 7/8 (3.5 quarters)
    assert.ok(!setSig(song, 4, 5, 3)); // invalid denominator
    assert.deepEqual(barLines(song, 0, 16).map((b) => [b.t, b.bar]), [[0, 0], [4, 1], [8, 2], [11.5, 3], [15, 4]]);
    assert.deepEqual(beatLines(song, 8, 11.5), [8.5, 9, 9.5, 10, 10.5, 11]); // 6 dashed + 2 bar lines = 7 beats
    assert.equal(barLength(song, 9), 3.5);
    assert.equal(barRound(song, 10.5), 11.5);
    assert.equal(barCeil(song, 8.1), 11.5);
    assert.equal(formatPos(11.5 + 1.25, song), '4.3.50'); // bar 4, beat 3 (eighths), halfway
    song.clips.push({ id: 1, name: 'a', start: 8, length: 1, y: 0, target: null, notes: [] });
    assert.equal(loopEnd(song), 11.5);
    // a change inside a bar cuts that bar short; later bars count on from the change
    setSig(song, 2, 3, 4);
    assert.deepEqual(barLines(song, 0, 9).map((b) => [b.t, b.bar]), [[0, 0], [2, 1], [5, 2], [8, 3]]);
    assert.ok(removeSig(song, 2));
    assert.ok(!removeSig(song, 0)); // the first one stays
    setSig(song, 0, 3, 4); // but can be changed
    assert.deepEqual(song.sigs.map((x) => `${x.at}:${x.num}/${x.den}`), ['0:3/4', '8:7/8']);
    assert.deepEqual(meter(song).map((x) => x.bar), [0, 3]); // 8 quarters of 3/4 = 2⅔ → 3 bars
    // loading: invalid entries dropped, sorted, 4/4 at 0 added when missing
    assert.deepEqual(normalizeSigs([{ at: 6, num: 5, den: 8 }, { at: 2, num: 0, den: 4 }, null]), [{ at: 0, num: 4, den: 4, gridBeats: [0, 1, 2, 3] }, { at: 6, num: 5, den: 8, gridBeats: [0, 1, 2, 3, 4] }]);
    assert.deepEqual(normalizeSong({ clips: [] }).sigs, [{ at: 0, num: 4, den: 4, gridBeats: [0, 1, 2, 3] }]);
}

// automation clips
{
    const song = emptySong();
    const a = addAutoClip(song, { start: 4, length: 4, target: 1, controller: 3 });
    assert.ok(isAuto(a));
    assert.equal(a.name, 'Automation', 'automation clips are named so on creation');
    assert.deepEqual(a.notes, []);
    assert.equal(autoValue(a, 1), null, 'no points: no value');
    assert.deepEqual(automationAt(song, 5), [], 'clips without points do nothing');
    a.points.push({ t: 1, v: 0, r: 0 }, { t: 3, v: 1, r: 0 });
    assert.equal(autoValue(a, 0), 0, 'holds before the first point');
    assert.ok(Math.abs(autoValue(a, 2) - 0.5) < 1e-9, 'linear between points');
    assert.equal(autoValue(a, 3.9), 1, 'holds after the last point');
    assert.equal(pointIndex(a.points, 2), 1);
    assert.equal(pointIndex(a.points, 3), 2, 'same time goes after');
    // rounding a corner bends the curve off the straight lines
    a.points.splice(1, 0, { t: 2, v: 1, r: 0 });
    const sharp = autoValue(a, 1.9);
    a.points[1].r = 1;
    assert.ok(autoValue(a, 1.9) < sharp, 'rounded corner stays below the sharp peak');
    assert.equal(autoValue(a, 2.9), 1, 'flat part after the corner');
    a.points[1].r = 0;
    const at = automationAt(song, 6);
    assert.equal(at.length, 1);
    assert.equal(at[0].clip, a);
    assert.equal(at[0].value, 1);
    assert.deepEqual(automationAt(song, 8), [], 'clip end is exclusive');
    assert.deepEqual(automationAt(song, 3.9), []);
    // normalising keeps automation fields; note clips stay without them
    const n = addClip(song, { start: 0, length: 4 });
    const loaded = normalizeSong(JSON.parse(JSON.stringify({ ...song, clips: [...song.clips, { ...a, id: 99, points: [{ t: 2, v: 3, r: -1 }, { t: 1, v: 0.5 }, { t: 'x', v: 1 }] }] })));
    const la = loaded.clips.find((c) => c.id === a.id);
    assert.equal(la.kind, 'auto');
    assert.equal(la.controller, 3);
    assert.deepEqual(la.points, a.points);
    assert.deepEqual(loaded.clips.find((c) => c.id === 99).points, [{ t: 1, v: 0.5, r: 0 }, { t: 2, v: 1, r: 0 }], 'sorted, clamped, invalid dropped');
    const ln = loaded.clips.find((c) => c.id === n.id);
    assert.equal('kind' in ln, false);
    assert.equal('points' in ln, false);
    // duplicate copies the points, trimming the start shifts them
    const d = duplicateClip(song, a);
    assert.ok(isAuto(d) && d.points !== a.points && d.points.length === 3);
    const orig = structuredClone(a);
    a.start = 5; a.length = 3;
    trimClipStart(a, 5, orig);
    assert.deepEqual(a.points.map((p) => p.t), [0, 1, 2]);
}

// pitch bends: relative to the note pitch, same curve maths, saved and normalised
{
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
    const n = { pitch: 60.25, start: 2, length: 4, vel: 0.5 };
    assert.equal(notePitchAt(n, 3), 60.25, 'no bend: constant');
    n.bends = [{ t: 2, d: 2, r: 0 }];
    near(notePitchAt(n, 1), 61.25);
    near(notePitchAt(n, 3), 62.25, 'holds after the last point');
    assert.deepEqual(bendPoints(n)[0], { t: 0, d: 0, r: 0 });
    n.bends = [{ t: 1, d: 200, r: 0 }];
    assert.equal(notePitchAt({ ...n, pitch: 120 }, 2), 127, 'clamped to the MIDI range');
    const song = emptySong();
    const c = addClip(song, { length: 8 });
    c.notes.push({ ...n, bends: [{ t: 3, d: -1, r: 0.5 }, { t: 0, d: 4 }, { t: 1, d: 99 }, { t: 'x', d: 1 }] }, { pitch: 62, start: 0, length: 1, vel: 0.3 });
    const loaded = normalizeSong(JSON.parse(JSON.stringify(song))).clips[0].notes;
    assert.deepEqual(loaded[0].bends, [{ t: 1, d: BEND_MAX, r: 0 }, { t: 3, d: -1, r: 0.5 }], 'sorted, clamped, t = 0 / invalid dropped');
    assert.equal('bends' in loaded[1], false);
}

// velocity curves
{
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
    const n = { pitch: 60, start: 2, length: 4, vel: 0.5 };
    assert.equal(noteVelAt(n, 3), 0.5, 'no curve: constant');
    n.vels = [{ t: 2, v: 1, r: 0 }];
    near(noteVelAt(n, 1), 0.75);
    assert.equal(noteVelAt(n, 3.5), 1, 'holds after the last point');
    assert.deepEqual(notePoints(n)[0], { t: 0, v: 0.5, r: 0 });
    // saved and loaded; invalid / t = 0 points dropped, plain notes stay plain
    const song = emptySong();
    const c = addClip(song, { length: 8 });
    c.notes.push({ ...n, vels: [{ t: 0, v: 0.2 }, { t: 2, v: 1, r: 0 }, { t: 'x', v: 0 }] }, { pitch: 62, start: 0, length: 1, vel: 0.3 });
    const loaded = normalizeSong(JSON.parse(JSON.stringify(song))).clips[0].notes;
    assert.deepEqual(loaded[0].vels, [{ t: 2, v: 1, r: 0 }]);
    assert.equal('vels' in loaded[1], false);

    // one note: its own curve in clip time
    assert.deepEqual(groupVelCurve([n]), [{ t: 2, v: 0.5, r: 0 }, { t: 4, v: 1, r: 0 }]);
    // equal constant notes: one value
    const a = { pitch: 60, start: 0, length: 1, vel: 0.6 };
    const b = { pitch: 64, start: 0, length: 1, vel: 0.6 };
    const d = { pitch: 67, start: 2, length: 2, vel: 0.6 };
    assert.deepEqual(groupVelCurve([a, b, d]), [{ t: 0, v: 0.6, r: 0 }]);
    // chord notes with different velocities average at their shared start
    b.vel = 0.8;
    assert.deepEqual(groupVelCurve([a, b, d]).map((p) => +p.v.toFixed(6)), [0.7, 0.6]);
    // a ramp from 0 at t=0 to 1 at t=4: every note follows it
    applyVelCurve([a, b, d], [{ t: 0, v: 0, r: 0 }, { t: 4, v: 1, r: 0 }]);
    assert.equal(a.vel, 0); assert.equal(b.vel, 0);
    assert.deepEqual(a.vels, [{ t: 1, v: 0.25, r: 0 }], 'value at the note end where the line continues');
    near(d.vel, 0.5);
    assert.deepEqual(d.vels, [{ t: 2, v: 1, r: 0 }]);
    near(noteVelAt(d, 1), 0.75);
    // and the group curve read back from the notes is the same line
    assert.deepEqual(groupVelCurve([a, b, d]).map((p) => [p.t, +p.v.toFixed(6)]), [[0, 0], [1, 0.25], [2, 0.5], [4, 1]]);
    // a flat curve removes the note curves again
    applyVelCurve([a, b, d], [{ t: 0, v: 0.9, r: 0 }]);
    for (const x of [a, b, d]) { assert.equal(x.vel, 0.9); assert.equal('vels' in x, false); }
    // points beyond a note's end inside its own curve are cut at the end
    const long = { pitch: 60, start: 0, length: 1, vel: 0, vels: [{ t: 2, v: 1, r: 0 }] };
    assert.deepEqual(groupVelCurve([long]), [{ t: 0, v: 0, r: 0 }, { t: 1, v: 0.5, r: 0 }]);
}

// new piano-roll notes carry a velocity point at their end; it follows length edits
{
    const n = withVelEnd({ pitch: 60, start: 2, length: 1, vel: 0.7 });
    assert.deepEqual(n.vels, [{ t: 1, v: 0.7, r: 0 }]);
    assert.deepEqual(velsForLength(n.vels, 1, 2), [{ t: 2, v: 0.7, r: 0 }]);
    const inner = [{ t: 0.5, v: 0.2, r: 0.5 }, { t: 1, v: 0.9, r: 0 }];
    assert.deepEqual(velsForLength(inner, 1, 0.5), [{ t: 0.5, v: 0.9, r: 0 }], 'a swallowed point gives way to the end');
    assert.deepEqual(velsForLength(inner, 1, 0.75), [{ t: 0.5, v: 0.2, r: 0.5 }, { t: 0.75, v: 0.9, r: 0 }]);
    const free = [{ t: 0.5, v: 0.2, r: 0 }];
    assert.equal(velsForLength(free, 1, 2), free, 'no point at the end: unchanged');
    // flat notes with end points stay points in the shared strip curve (no collapse that drops them)
    const a = withVelEnd({ pitch: 60, start: 0, length: 1, vel: 0.5 });
    const b = withVelEnd({ pitch: 60, start: 1, length: 1, vel: 0.5 });
    assert.deepEqual(groupVelCurve([a, b]).map((p) => p.t), [0, 1, 2]);
    applyVelCurve([a, b], groupVelCurve([a, b]));
    assert.deepEqual(b.vels, [{ t: 1, v: 0.5, r: 0 }]);
    // a line over both ramps each note from its start to its end
    applyVelLine([a, b], { t: 0, v: 0 }, { t: 2, v: 1 });
    assert.deepEqual([a.vel, a.vels[0].v, b.vel, b.vels[0].v], [0, 0.5, 0.5, 1]);
}

// Shift+drag line in the velocity strip: note starts and curve points it spans snap onto it
{
    const a = { pitch: 60, start: 0, length: 1, vel: 0.8 };
    const b = { pitch: 62, start: 2, length: 2, vel: 0.8, vels: [{ t: 1, v: 0.2, r: 0.5 }, { t: 3, v: 0.4, r: 0 }] };
    const c = { pitch: 64, start: 6, length: 1, vel: 0.3 };
    // drawn backwards (end first): from t=4 / v=1 to t=0 / v=0
    assert.equal(applyVelLine([a, b, c], { t: 4, v: 1 }, { t: 0, v: 0 }), true);
    assert.equal(a.vel, 0);
    assert.equal(b.vel, 0.5);
    assert.deepEqual(b.vels, [{ t: 1, v: 0.75, r: 0.5 }, { t: 3, v: 0.4, r: 0 }], 'points past the line keep their value, rounding stays');
    assert.equal(c.vel, 0.3, 'notes outside the line are untouched');
    assert.equal(applyVelLine([a, b, c], { t: 0, v: 0 }, { t: 4, v: 1 }), false, 'nothing left to change');
    // a vertical line (one time) sets the value there
    assert.equal(applyVelLine([c], { t: 6, v: 0.2 }, { t: 6, v: 0.9 }), true);
    assert.equal(c.vel, 0.9);
}

console.log('song tests passed');

// Linked clones share their notes; detaching copies them; JSON round trips re-share them by link id.
{
    const song = emptySong();
    const a = addClip(song, { length: 4 });
    a.name = 'Bass';
    a.notes.push({ pitch: 40, start: 0, length: 1, vel: 0.8 });
    const dup = duplicateClip(song, a);
    assert.equal(dup.name, 'Bass', 'no copy suffix');
    assert.equal(isLinked(song, a), false);
    const b = cloneClip(song, a);
    const c = cloneClip(song, b);
    assert.equal(b.notes, a.notes);
    assert.equal(c.notes, a.notes);
    assert.equal(linkedClips(song, a).length, 3);
    const dup2 = duplicateClip(song, b);
    assert.equal(dup2.link, undefined);
    assert.notEqual(dup2.notes, a.notes);
    const loaded = normalizeSong(JSON.parse(JSON.stringify(song)));
    const [la, , lb, lc] = loaded.clips;
    assert.equal(lb.notes, la.notes);
    assert.equal(lc.notes, la.notes);
    assert.equal(loaded.clips[1].link, undefined);
    detachClip(song, c);
    assert.notEqual(c.notes, a.notes);
    assert.deepEqual(c.notes, a.notes);
    assert.equal(c.link, undefined);
    assert.equal(linkedClips(song, a).length, 2);
    removeClip(song, b.id);
    assert.equal(isLinked(song, a), false, 'the last remaining clone becomes standalone');
    assert.equal(a.link, undefined);
}

// The link id is the source clip's id; a group that loses its source promotes its earliest clip.
{
    const song = emptySong();
    const src = addClip(song, { start: 8, length: 4 });
    const c1 = cloneClip(song, src);
    c1.start = 16;
    const c2 = cloneClip(song, c1); // a clone of a clone belongs to the same source
    c2.start = 4;
    assert.equal(src.link, src.id);
    assert.equal(c2.link, src.id);
    assert.equal(isClone(song, src), false);
    assert.equal(isClone(song, c1), true);
    assert.equal(linkSource(song, c2), src);
    removeClip(song, src.id);
    assert.equal(c1.link, c2.id, 'the earliest remaining clip becomes the source');
    assert.equal(isClone(song, c2), false);
    assert.equal(linkSource(song, c1), c2);
    const c3 = cloneClip(song, c1);
    detachClip(song, c2);
    assert.equal(c2.link, undefined);
    assert.ok([c1, c3].every((c) => c.link === c1.id), 'detaching the source promotes another');
    // loading a group whose source is gone repairs it the same way
    const loaded = normalizeSong({ clips: [{ id: 5, start: 4, link: 9 }, { id: 6, start: 0, y: 34, link: 9 }] });
    assert.deepEqual(loaded.clips.map((c) => c.link), [6, 6]);
    assert.equal(loaded.clips[0].notes, loaded.clips[1].notes);
}

// Loading puts freely placed clips on lanes without overlaps; starts may be negative.
{
    const n = normalizeSong({ clips: [
        { id: 1, start: 0, length: 4, y: 5 },
        { id: 2, start: 2, length: 4, y: 20 }, // rounds to lane 1 (34)
        { id: 3, start: 1, length: 2, y: 12 }, // rounds to lane 0, overlaps clip 1 and lane 1 has clip 2
        { id: 4, start: -8, length: 4, y: 0 },
    ] });
    assert.deepEqual(n.clips.map((c) => c.y), [0, LANE_H, 2 * LANE_H, 0]);
    assert.equal(n.clips[3].start, -8);
}

// Before time zero the first time signature continues backwards: bars 0, -1, ...
{
    const song = emptySong();
    assert.deepEqual(barLines(song, -8, 4).map((b) => [b.t, b.bar]), [[-8, -2], [-4, -1], [0, 0], [4, 1]]);
    assert.deepEqual(beatLines(song, -2, 0), [-2, -1]);
    assert.equal(formatPos(-3, song), '0.2.00');
    assert.equal(formatPos(-8, song), '-1.1.00');
    assert.equal(formatPos(5, song), '2.2.00');
}
// Beat visibility is version-compatible, normalized, and independent of meter timing.
{
    const song = emptySong();
    setSig(song, 0, 7, 8, [6, 2, 0, 2, -1, 7, 0.5, '1']);
    assert.deepEqual(song.sigs[0].gridBeats, [0, 2, 6]);
    const m = meter(song);
    for (let bar = -1; bar <= 2; bar++) for (let beat = 0; beat < 7; beat++) {
        assert.equal(gridBeatEnabled(m, bar * 3.5 + beat * 0.5), [0, 2, 6].includes(beat));
    }
    assert.deepEqual(beatLines(song, 0, 3.5), [0.5, 1, 1.5, 2, 2.5, 3], 'musical beat lines are not filtered globally');
    assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(song))).sigs, song.sigs, 'visibility survives project JSON');
    setSig(song, 3.5, 3, 4, []);
    assert.deepEqual(song.sigs[1].gridBeats, [], 'all lines may be hidden');
    assert.equal(gridBeatEnabled(meter(song), 3.5), false, 'new segment visibility applies at its boundary');
    assert.equal(barLength(song, 3.5), 3, 'meter remains unchanged');
    const legacy = normalizeSong({ sigs: [{ at: 0, num: 7, den: 8 }] });
    assert.deepEqual(legacy.sigs[0].gridBeats, [0, 1, 2, 3, 4, 5, 6], 'legacy signatures show every beat');
}

// ---- consolidate / split: the song plays the same afterwards ----
{
    const played = (song) => notesStarting(song, -100, 100)
        .map((e) => `${e.note.pitch}@${clean(e.start)}-${clean(e.end)}v${e.note.vel}`).sort();
    const song = emptySong();
    const a = addClip(song, { start: 0, length: 4, target: 3 });
    a.notes.push({ pitch: 60, start: 0, length: 6, vel: 0.5 }, { pitch: 61, start: 5, length: 1, vel: 0.5 }, { pitch: 62, start: -1, length: 3, vel: 0.5 });
    const b = addClip(song, { start: 6, length: 2, target: 9 });
    b.notes.push({ pitch: 64, start: 1, length: 1, vel: 0.9, vels: [{ t: 0.5, v: 0.2, r: 0 }] });
    const clone = cloneClip(song, b);
    clone.start = 8;
    const other = addClip(song, { start: 2, length: 4, y: LANE_H, target: 1 });
    const auto = addAutoClip(song, { start: 0, length: 2, y: 2 * LANE_H });
    assert.equal(canConsolidate(song, [a]), false, 'one clip');
    assert.equal(canConsolidate(song, [a, other]), true, 'different lanes');
    assert.equal(canConsolidate(song, [a, clone]), true, 'unselected clips do not disable consolidation');
    assert.equal(canConsolidate(song, [a, auto]), false);
    const before = played(song);
    const m = consolidateClips(song, [clone, a, b]);
    assert.deepEqual(played(song), before, 'same notes, same times, cut where the clips ended');
    assert.deepEqual([m.start, m.length, m.target, m.name, m.link], [0, 10, 9, clone.name, undefined], 'module and name of the first selected clip');
    assert.equal(song.clips.length, 3);
    assert.ok(!song.clips.includes(a) && !song.clips.includes(b) && !song.clips.includes(clone));
    assert.equal(m.notes.find((n) => n.pitch === 60).length, 4, 'cut at the old clip end');
    assert.ok(!m.notes.some((n) => n.pitch === 61 || n.pitch === 62), 'hidden notes are dropped');
    m.notes.find((n) => n.pitch === 64).vel = 0.1;
    assert.equal(b.notes[0].vel, 0.9, 'own copies of the notes');

    // split: same sound, linked clones are detached first, edges are strict
    const before2 = played(song);
    assert.equal(splitClip(song, m, 0), null);
    assert.equal(splitClip(song, m, 10), null);
    const r = splitClip(song, m, 7.5);
    assert.deepEqual([m.start, m.length, r.start, r.length, r.target, r.y], [0, 7.5, 7.5, 2.5, 9, m.y]);
    assert.deepEqual(played(song).filter((x) => !x.startsWith('64@7')), before2.filter((x) => !x.startsWith('64@7')));
    assert.ok(played(song).includes('64@7-7.5v0.1'), 'a note across the cut ends there');
    assert.ok(r.notes.every((n) => n.start >= 0) && m.notes.every((n) => n.start < 7.5));
    const src = addClip(song, { start: 20, length: 4 });
    src.notes.push({ pitch: 50, start: 3, length: 1, vel: 0.5 });
    const twin = cloneClip(song, src);
    twin.start = 30;
    const tr = splitClip(song, twin, 32);
    assert.ok(!isLinked(song, twin) && !isLinked(song, src), 'the split clone is detached');
    assert.equal(src.length, 4);
    assert.equal(src.notes.length, 1);
    assert.equal(tr.notes[0].start, 1);
    // Automation cannot consolidate; splitting still preserves its curve.
    const s2 = emptySong();
    const p = addAutoClip(s2, { start: 0, length: 2, target: 4, controller: 2 });
    p.points = [{ t: -1, v: 0, r: 0 }, { t: 1, v: 1, r: 0 }];
    const q = addAutoClip(s2, { start: 3, length: 2, target: 5, controller: 7 });
    q.points = [{ t: 0, v: 0.2, r: 0 }, { t: 4, v: 1, r: 0 }];
    const values = (sg, ts) => ts.map((t) => automationAt(sg, t)[0]?.value ?? null);
    const ts = [0, 0.5, 1, 1.5, 1.99, 3, 3.5, 4.5, 4.99];
    const v0 = values(s2, ts);
    assert.equal(canConsolidate(s2, [p, q]), false, 'automation-only consolidation is disabled');
    assert.equal(consolidateClips(s2, [p, q]), null);
    const ar = splitClip(s2, q, 3.5);
    values(s2, ts).forEach((v, i) => assert.ok(Math.abs(v - v0[i]) < 1e-9, `split auto at ${ts[i]}`));
    assert.equal(ar.start, 3.5);
}

// Cross-lane consolidation preserves timing, routes to the first selected target,
// and skips occupied lanes without moving unselected clips.
{
    const song = emptySong();
    const early = addClip(song, { start: 0, length: 4, y: 2 * LANE_H, target: 3 });
    early.notes.push({ pitch: 60, start: 1, length: 6, vel: 0.7 });
    const first = addClip(song, { start: 6, length: 4, y: 0, target: 9 });
    first.name = 'First selected';
    first.notes.push({ pitch: 64, start: 0.5, length: 2, vel: 0.9 });
    const blocker = addClip(song, { start: 4, length: 2, y: 0, target: 1 });
    const secondBlocker = addClip(song, { start: 2, length: 2, y: LANE_H });
    const before = structuredClone([blocker, secondBlocker]);
    const merged = consolidateClips(song, [first, early]);
    assert.deepEqual([merged.start, merged.length, merged.target, merged.name, merged.y], [0, 10, 9, 'First selected', 2 * LANE_H]);
    assert.deepEqual(merged.notes.map(n => [n.pitch, n.start, n.length]), [[60, 1, 3], [64, 6.5, 2]]);
    assert.deepEqual([blocker, secondBlocker], before, 'unselected clips are untouched');
}

// .clip files: relative positions, no ids / links, module types kept; parsing validates
{
    const s = emptySong();
    const a = addClip(s, { start: 4, y: LANE_H, length: 2, target: 3 });
    a.name = 'Riff';
    a.notes.push({ pitch: 60, start: 0.5, length: 1, vel: 0.7 });
    const clone = cloneClip(s, a);
    clone.start = 8;
    const auto = addAutoClip(s, { start: 6, y: 2 * LANE_H, target: 5, controller: 2 });
    auto.points.push({ t: 0, v: 0.2, r: 0 }, { t: 1, v: 0.9, r: 0 });
    const types = { 3: 'MULTIMIDI', 5: 'FILTER' };
    const text = clipFileText([clone, auto], (id) => types[id] ?? null);
    const data = JSON.parse(text);
    assert.equal(text, JSON.stringify(data), 'clip file is compact JSON');
    assert.ok(!text.includes('\n'), 'clip file occupies one line');
    assert.equal(data.format, CLIP_FORMAT);
    assert.equal(data.version, 1);
    assert.deepEqual(data.clips.map((c) => [c.start, c.y, c.targetType, 'id' in c, 'link' in c]), [[2, 0, 'MULTIMIDI', false, false], [0, LANE_H, 'FILTER', false, false]]);
    const clips = parseClipFile(text);
    assert.deepEqual(parseClipFile(JSON.stringify(data, null, 2)), clips, 'formatted clip files still load');
    assert.equal(clips.length, 2);
    assert.deepEqual([clips[0].name, clips[0].target, clips[0].targetType, clips[0].link], ['Riff', 3, 'MULTIMIDI', undefined]);
    assert.deepEqual(clips[0].notes, a.notes);
    assert.notEqual(clips[0].notes, a.notes);
    assert.ok(isAuto(clips[1]));
    assert.deepEqual([clips[1].controller, clips[1].targetType], [2, 'FILTER']);
    assert.deepEqual(clips[1].points.map((p) => [p.t, p.v]), [[0, 0.2], [1, 0.9]]);
    assert.equal(s.clips[0].link, a.id, 'saving leaves the song alone');
    assert.throws(() => parseClipFile('{"format":"modsynth-module","modules":[]}'), /not a PHILSYNTH \.clip file/);
    assert.throws(() => parseClipFile(JSON.stringify({ format: CLIP_FORMAT, clips: [null] })), /no clips/);
    assert.throws(() => parseClipFile('nope'));
    assert.equal(CLIP_FORMAT, 'philsynth-clip');
    // clip files saved before the PHILSYNTH rename still load
    assert.equal(parseClipFile(text.replace(CLIP_FORMAT, 'modsynth-clip')).length, clips.length);
}
console.log('link tests passed');

// ---- micropitch: float pitches, the key is the pitch rounded (halves up) ----
{
    assert.equal(basePitch(59.5), 60, '59.5 = C4 - 50 cents');
    assert.equal(basePitch(59.49), 59, '59.49 = B3 + 49 cents');
    assert.equal(basePitch(60.5), 61);
    assert.equal(centsOf(59.5), -50);
    assert.equal(centsOf(59.49), 49);
    assert.equal(centsOf(60.123), 12.3);
    assert.equal(centsOf(60), 0);
    assert.equal(noteName(59.5), 'C4');
    assert.equal(noteName(59.49), 'B3');
    assert.equal(isBlack(60.6), true, 'C#4 - 40 cents is a black key');
    assert.equal(withCents(60, 12.5), 60.125);
    assert.equal(withCents(60, 80), 60.499, 'cents stay below +50 (the key does not change)');
    assert.equal(withCents(60, -80), 59.5);
    assert.equal(withCents(0, -20), 0, 'not below pitch 0');
    assert.equal(withCents(127, 20), 127, 'not above PITCH_MAX');
    assert.deepEqual([centsLabel(12.34), centsLabel(-5), centsLabel(0)], ['+12.3 ct', '−5 ct', '±0 ct']);
    // tuned pitches survive saving (project and clip file); whole-number pitches stay whole
    const song = emptySong();
    const clip = addClip(song, { length: 4 });
    clip.notes.push({ pitch: 60.125, start: 0, length: 1, vel: 0.8 }, { pitch: 64, start: 1, length: 1, vel: 0.8 });
    const back = normalizeSong(JSON.parse(JSON.stringify(song)));
    assert.deepEqual(back.clips[0].notes.map((n) => n.pitch), [60.125, 64]);
    assert.ok(Number.isInteger(back.clips[0].notes[1].pitch));
    const file = parseClipFile(clipFileText([clip]));
    assert.deepEqual(file[0].notes.map((n) => n.pitch), [60.125, 64]);
}
console.log('micropitch tests passed');

// ---- idea storage: clips above the first lane (y < 0), free, never played by the song ----
{
    const song = emptySong();
    const lane = addClip(song, { start: 0, length: 4, y: LANE_H });
    const idea = addClip(song, { start: 1.37, length: 16, y: -50 });
    const twin = addClip(song, { start: 1.37, length: 16, y: -50 }); // ideas may overlap
    assert.ok(isIdea(idea) && !isIdea(lane));
    assert.equal(ideaY(-3), -LANE_H, 'an idea lies entirely above the first lane');
    assert.equal(ideaY(-100.5), -100.5, 'at any height above it');
    assert.ok(clipSilent(song, idea) && !clipSilent(song, lane));
    assert.equal(songEnd(song), 4, 'ideas do not lengthen the song');
    assert.equal(loopEnd(song), 4);
    assert.equal(canConsolidate(song, [idea, twin]), true, 'MIDI ideas can be consolidated');
    const back = normalizeSong(JSON.parse(JSON.stringify(song)));
    assert.deepEqual(back.clips.map((c) => [c.start, c.y]), [[0, LANE_H], [1.37, -50], [1.37, -50]], 'saved ideas keep their free place');
    assert.equal(normalizeSong({ clips: [{ start: 0, y: -10 }] }).clips[0].y, -LANE_H);
}
console.log('idea storage tests passed');

// A new project starts with one empty, selected bar of 4/4; a song with clips always has one selected.
{
    const song = newSong();
    assert.equal(song.clips.length, 1);
    assert.deepEqual([song.clips[0].start, song.clips[0].length, song.clips[0].y, song.clips[0].notes.length], [0, 4, 0, 0]);
    assert.deepEqual(song.sigs, [{ at: 0, num: 4, den: 4, gridBeats: [0, 1, 2, 3] }]);
    assert.equal(song.selected, song.clips[0].id);
    assert.equal(normalizeSong(JSON.parse(JSON.stringify(song))).selected, song.clips[0].id, 'saved and loaded it stays selected');
    // a missing selection picks the lane clip nearest the start; ideas only when nothing else is there
    const s2 = normalizeSong({ clips: [{ id: 1, start: -2, y: -40 }, { id: 2, start: 8, y: LANE_H }, { id: 3, start: 4, y: 0 }], selected: null });
    assert.equal(s2.selected, 3);
    assert.equal(normalizeSong({ clips: [{ id: 5, start: 3, y: -40 }] }).selected, 5);
    assert.equal(normalizeSong({ clips: [] }).selected, null);
    // removing the selected clip selects the nearest one
    removeClip(s2, 3);
    assert.equal(s2.selected, 2);
    removeClip(s2, 2);
    assert.equal(s2.selected, 1, 'only an idea left: it gets selected');
    removeClip(s2, 1);
    assert.equal(s2.selected, null);
    assert.equal(nearestClip(emptySong()), null);
}
console.log('new song tests passed');
