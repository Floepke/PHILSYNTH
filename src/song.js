// Song: the clips on the TimeLine and the notes inside them.
// All times and lengths are float quarter notes; note times are relative to the clip start.
//   song = { clips, sigs, selected (clip id | null), snap: { base, div, free? }, nextId, restart?, mutes, solos }
//   snap.free disables piano-roll time snapping only; base/div still define the visual grid.
//   mutes = muted TimeLine lanes [lane index (0 = top)], sorted: their clips are not played
//   solos = soloed lanes, sorted: while any lane is soloed only soloed lanes play (mute still wins)
//   sigs = time signature changes [{ at (quarters), num, den }], sorted, the first one at 0.
//          Each change starts a new bar, so a change inside a bar cuts that bar short.
//   clip = { id, name, start, length, y (lane * LANE_H, px), target (module number | null), color, notes }
//   color: new clips get a random palette '#rrggbb'; null inherits the target module's color.
//   start may be negative: clips before time zero are parked there (never played by the song,
//   the part of a clip that reaches past zero does play). Clips sit on lanes LANE_H px high.
//   Idea storage: a clip with y < 0 (y <= -LANE_H) lies above the first lane, placed freely (any
//   start, any y, overlaps allowed). Ideas are never played by the song (isIdea, clipSilent).
//   note = { pitch (float MIDI note number, see modmidi.js), start, length, vel (0..1), vels? }
//   Micropitch: the fraction is the tuning, 60.25 = C4 + 25 cents. A note belongs to the key its
//   pitch rounds to (halves round up): 59.5 is C4 - 50 cents, 59.49 is B3 + 49 cents (basePitch,
//   centsOf). Whole-number pitches (older projects) are plain keys and sound as before.
//   Velocity can change while a note sounds: note.vel is the velocity at the note start and the
//   optional note.vels = [{ t (quarters after the note start, > 0), v (0..1), r (0..1 rounding) }]
//   continues the curve (same curve maths as automation). Playback sends the changes as MODMIDI
//   noteMod. Treat vels as immutable: edits assign a new array (notes copied with {...n} share it).
//   Pitch bends: the optional note.bends = [{ t (quarters after the note start, > 0), d (semitones
//   relative to note.pitch), r (0..1 rounding) }] bend the pitch while the note sounds, from
//   note.pitch at the start (same curve maths; notePitchAt). Relative, so moving / transposing /
//   tuning a note carries its bend along. Immutable like vels. Playback sends it as noteMod.
// Automation clips have kind: 'auto' and drive one controller of the target module instead of
// playing notes (their notes array stays empty):
//   clip.controller = controller number of the target (same numbering as the LFO Out Controller)
//   clip.points = [{ t (quarters from the clip start), v (0..1 of the controller range), r (0..1 rounding) }]
//   Between points the value moves in straight lines; a point with r > 0 gets a rounded corner
//   (same curve maths as the WAVESHAPER curve, see curve.js). Before the first / after the last
//   point the value holds.
// Audio clips have kind: 'audio' and an audio object { id, sampleRate, channels, frames, span,
// offset }. The WAV is stored separately by id. span is its full length in quarter notes; offset
// is the source position at the clip start, also in quarters. Linked clips share the object;
// standalone copies may use the same immutable WAV while keeping independent edit state.
// Linked clones: clips with the same clip.link share ONE notes array (points for automation clips)
// in memory, so editing one edits them all. The toolbar keeps their name, Send to and controller
// equal too, as does the color menu; position and length stay per clip. clip.link is the id of the group's source clip (the original the others were cloned from);
// when the source is deleted or detached, the earliest remaining clip becomes the source.
// The project file stores every clip's notes; loading re-shares them.
import { curvePolyline, sampleAt } from './curve.js';
import { CLIP_FORMAT, isFormat, jsonFileText } from './fileformat.js';
import { cleanColor } from './modcolor.js';
import { MODULE_COLOR_PALETTE } from './modulecolorpalette.js';
import { isRecordingId } from './audioeditor/id.js';

export const SNAP_BASES = [1, 2, 4, 8, 16, 32, 64, 128]; // whole, half, quarter, eighth, 16th, ... note
export const SNAP_NAMES = { 1: 'Whole', 2: 'Half', 4: 'Quarter', 8: 'Eighth', 16: '16th', 32: '32nd', 64: '64th', 128: '128th' };
export const BAR = 4; // quarters per bar in 4/4 (the default time signature)
export const LANE_H = 34; // TimeLine lane height (px) = clip height
export const SIG_DENS = [1, 2, 4, 8, 16, 32];
export const SIG_NUM_MAX = 32;
export const PIANO_LOW = 21; // A0
export const PIANO_HIGH = 108; // C8
export const PITCH_MAX = 127;
export const DEFAULT_VEL = 0.8;

// Micropitch: the key a pitch belongs to (halves round up) and its tuning from that key in cents
// (-50 .. < +50). The piano roll draws a note in its key's column and lights that key up.
export const basePitch = (pitch) => Math.floor(pitch + 0.5);
export const centsOf = (pitch) => Math.round((pitch - basePitch(pitch)) * 100 * 1e6) / 1e6;
export const CENTS_MIN = -50;
export const CENTS_MAX = 49.9; // +50 belongs to the next key (as its -50)
// the pitch of `key` tuned by `cents` (clamped to CENTS_MIN..CENTS_MAX, and to 0..PITCH_MAX)
export const withCents = (key, cents) => {
    const c = Math.min(CENTS_MAX, Math.max(CENTS_MIN, cents));
    return Math.min(PITCH_MAX, Math.max(0, Math.round((key + c / 100) * 1e9) / 1e9));
};
// "+12.5 ct" / "-3 ct" / "0 ct"
export const centsLabel = (cents) => {
    const c = Math.round(cents * 10) / 10;
    return `${c > 0 ? '+' : c < 0 ? '−' : '±'}${Math.abs(c)} ct`;
};

const BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];
export const isBlack = (pitch) => BLACK[((basePitch(pitch) % 12) + 12) % 12];
export const inPiano = (pitch) => pitch >= PIANO_LOW && pitch <= PIANO_HIGH;
export const noteName = (pitch) => {
    const p = basePitch(pitch);
    return `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][((p % 12) + 12) % 12]}${Math.floor(p / 12) - 1}`;
};

// Grid step in quarters: base note value divided by `div` (Quarter ÷ 3 = quarter triplets = 1/3,
// Whole ÷ 3 = 4/3, Half ÷ 5 = 2/5).
export const snapStep = ({ base = 16, div = 1 } = {}) => 4 / base / div;
export const clean = (v) => Math.round(v * 1e9) / 1e9; // keep 0.1 + 0.2 style float noise out of the project
export const snapRound = (t, step) => clean(step === 0 ? t : Math.round(t / step) * step);
export const snapFloor = (t, step) => clean(step === 0 ? t : Math.floor(t / step + 1e-9) * step);
export const pianoTimeStep = (snap) => snap?.free === true ? 0 : snapStep(snap);

export const emptySong = () => ({ clips: [], sigs: [{ at: 0, num: 4, den: 4, gridBeats: [0, 1, 2, 3] }], selected: null, snap: { base: 16, div: 1 }, nextId: 1, mutes: [], solos: [] });

const num = (v, d) => (Number.isFinite(v) ? v : d);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const isAuto = (clip) => clip?.kind === 'auto';
export const isAudio = (clip) => clip?.kind === 'audio';

export function normalizeAudioContent(audio) {
    if (!isRecordingId(audio?.id) || !Number.isInteger(audio.sampleRate) || audio.sampleRate < 1 ||
            ![1, 2].includes(audio.channels) || audio.sampleRate * audio.channels * 3 > 0xffffffff ||
            !Number.isInteger(audio.frames) || audio.frames < 1 || audio.frames * audio.channels * 3 > 0xffffffff - 36 ||
            !Number.isFinite(audio.span) || audio.span <= 0 || !Number.isFinite(audio.offset)) {
        throw new Error('Invalid audio clip asset');
    }
    return { id: audio.id, sampleRate: audio.sampleRate, channels: audio.channels, frames: audio.frames, span: audio.span, offset: audio.offset };
}

// ---- time signatures ----
export const validSig = (n, d) => Number.isInteger(n) && n >= 1 && n <= SIG_NUM_MAX && SIG_DENS.includes(d);
export const normalizeGridBeats = (beats, num) => Array.isArray(beats)
    ? [...new Set(beats.filter((beat) => Number.isInteger(beat) && beat >= 0 && beat < num))].sort((a, b) => a - b)
    : Array.from({ length: num }, (_, beat) => beat);

// Visual beat/bar lines only: transport and snapping always use the full meter.
export function gridBeatEnabled(m, t) {
    const seg = segAt(m, t);
    const index = Math.round((t - seg.at) / seg.beat);
    const beat = ((index % seg.num) + seg.num) % seg.num;
    return normalizeGridBeats(seg.gridBeats, seg.num).includes(beat);
}

export function normalizeSigs(list) {
    const byAt = new Map();
    for (const x of Array.isArray(list) ? list : []) {
        if (!validSig(x?.num, x?.den) || !Number.isFinite(x.at) || x.at < 0) continue;
        byAt.set(clean(x.at), { at: clean(x.at), num: x.num, den: x.den, gridBeats: normalizeGridBeats(x.gridBeats, x.num) });
    }
    const sigs = [...byAt.values()].sort((a, b) => a.at - b.at);
    if (!sigs.length || sigs[0].at > 0) sigs.unshift({ at: 0, num: 4, den: 4, gridBeats: [0, 1, 2, 3] });
    return sigs;
}

// The time signature segments of a song: { at, end, num, den, len (quarters per bar), beat
// (quarters per beat), bar (0-based number of its first bar) }.
export function meter(song) {
    const sigs = song?.sigs?.length ? song.sigs : [{ at: 0, num: 4, den: 4 }];
    let bar = 0;
    return sigs.map((x, i) => {
        const end = sigs[i + 1]?.at ?? Infinity;
        const seg = { at: x.at, end, num: x.num, den: x.den, gridBeats: normalizeGridBeats(x.gridBeats, x.num), len: (x.num * 4) / x.den, beat: 4 / x.den, bar };
        if (end !== Infinity) bar += Math.ceil((end - x.at) / seg.len - 1e-9);
        return seg;
    });
}

export function segAt(m, t) {
    let seg = m[0];
    for (const x of m) if (x.at <= t + 1e-9) seg = x;
    return seg;
}

// Bar lines in [t0, t1]: [{ t, bar (0-based), seg }]
export function barLines(song, t0, t1, m = meter(song)) {
    const out = [];
    for (const seg of m) {
        if (seg.end <= t0 || (seg.at > t1 && seg !== m[0])) continue;
        let k = Math.ceil((t0 - seg.at) / seg.len - 1e-9);
        if (seg !== m[0]) k = Math.max(0, k); // the first segment also covers time before zero
        for (let t = seg.at + k * seg.len; t <= t1 && t < seg.end - 1e-9; t = seg.at + ++k * seg.len) out.push({ t: clean(t), bar: seg.bar + k, seg });
    }
    return out;
}

// Beat lines in [t0, t1] that are not bar lines.
export function beatLines(song, t0, t1, m = meter(song)) {
    const out = [];
    for (const seg of m) {
        if (seg.end <= t0 || (seg.at > t1 && seg !== m[0])) continue;
        let k = Math.ceil((t0 - seg.at) / seg.beat - 1e-9);
        if (seg !== m[0]) k = Math.max(0, k);
        for (let t = seg.at + k * seg.beat; t <= t1 && t < seg.end - 1e-9; t = seg.at + ++k * seg.beat) {
            if (k % seg.num) out.push(clean(t));
        }
    }
    return out;
}

// Nearest bar line to t / the first bar line at or after t / the bar length at t.
export function barRound(song, t, m = meter(song)) {
    const seg = segAt(m, t);
    const r = clean(seg.at + Math.round((t - seg.at) / seg.len) * seg.len);
    return Math.min(r, seg.end);
}
export function barCeil(song, t, m = meter(song)) {
    const seg = segAt(m, t);
    return Math.min(clean(seg.at + Math.ceil((t - seg.at) / seg.len - 1e-9) * seg.len), seg.end);
}
export const barLength = (song, t) => segAt(meter(song), t).len;

// Insert (or replace) the time signature starting at `at`.
export function setSig(song, at, n, d, gridBeats) {
    if (!validSig(n, d)) return false;
    song.sigs = normalizeSigs([...(song.sigs ?? []).filter((x) => Math.abs(x.at - at) > 1e-9), { at, num: n, den: d, gridBeats }]);
    return true;
}
// Move a signature to a bar of its preceding meter; realign later changes without reordering.
export function moveSig(song, at, to) {
    if (!Number.isFinite(to)) return false;
    const sigs = normalizeSigs(song.sigs);
    const index = sigs.findIndex(sig => Math.abs(sig.at - at) < 1e-9);
    if (index <= 0) return false;
    const previous = sigs[index - 1];
    const length = previous.num * 4 / previous.den;
    sigs[index].at = clean(previous.at + Math.max(1, Math.round((to - previous.at) / length)) * length);
    for (let i = index + 1; i < sigs.length; i++) {
        const prev = sigs[i - 1];
        const len = prev.num * 4 / prev.den;
        sigs[i].at = clean(prev.at + Math.max(1, Math.round((sigs[i].at - prev.at) / len)) * len);
    }
    if (sigs.every((sig, i) => sig.at === song.sigs[i].at)) return false;
    song.sigs = sigs;
    return true;
}

// Remove a change (the first signature at 0 cannot be removed, only changed).
export function removeSig(song, at) {
    if (at <= 1e-9) return false;
    const n = song.sigs.length;
    song.sigs = song.sigs.filter((x) => Math.abs(x.at - at) > 1e-9);
    return song.sigs.length !== n;
}

// Validated copy of a saved song (missing or broken parts get defaults).
export function normalizeSong(s) {
    const song = emptySong();
    if (!s || typeof s !== 'object') return song;
    song.sigs = normalizeSigs(s.sigs);
    if (SNAP_BASES.includes(s.snap?.base)) song.snap.base = s.snap.base;
    song.snap.div = Math.min(64, Math.max(1, Math.round(num(s.snap?.div, 1))));
    if (s.snap?.free === true) song.snap.free = true;
    const ids = new Set();
    for (const c of Array.isArray(s.clips) ? s.clips : []) {
        let id = Math.round(num(c?.id, 0));
        if (id < 1 || ids.has(id)) id = Math.max(0, ...ids) + 1;
        ids.add(id);
        const clip = {
            id,
            name: typeof c.name === 'string' ? c.name : 'Clip',
            start: num(c.start, 0),
            length: Math.max(1e-3, num(c.length, BAR)),
            y: num(c.y, 0) < 0 ? ideaY(num(c.y, 0)) : laneY(num(c.y, 0)),
            target: Number.isInteger(c.target) ? c.target : null,
            color: cleanColor(c.color),
            notes: c.kind === 'auto' || c.kind === 'audio' ? [] : (Array.isArray(c.notes) ? c.notes : [])
                .filter((n) => Number.isFinite(n?.pitch) && Number.isFinite(n.start) && n.length > 0)
                .map((n) => ({
                    pitch: Math.min(PITCH_MAX, Math.max(0, n.pitch)),
                    start: n.start,
                    length: n.length,
                    vel: Math.min(1, Math.max(0, num(n.vel, DEFAULT_VEL))),
                    ...velsOf(n),
                    ...bendsOf(n),
                })),
        };
        if (c.kind === 'auto') {
            clip.kind = 'auto';
            clip.controller = Math.max(0, Math.round(num(c.controller, 0)));
            clip.points = normalizePoints(c.points);
        } else if (c.kind === 'audio') {
            clip.kind = 'audio';
            clip.audio = normalizeAudioContent(c.audio);
        }
        if (c.editorView && typeof c.editorView === 'object') {
            const keys = c.kind === 'audio' ? ['sy', 'pixelsPerSecond'] : c.kind === 'auto' ? ['sy', 'ppq'] : ['sy', 'ppq', 'hx', 'hz', 'velW'];
            const view = Object.fromEntries(keys.filter((k) => Number.isFinite(c.editorView[k])).map((k) => [k, c.editorView[k]]));
            if (Object.keys(view).length) clip.editorView = view;
        }
        if (Number.isInteger(c.link) && c.link > 0) clip.link = c.link;
        song.clips.push(clip);
    }
    // linked clones share the content of the first clip of their group (same kind only)
    const groups = new Map();
    for (const clip of song.clips) {
        if (!clip.link) continue;
        const first = groups.get(clip.link);
        if (!first) { groups.set(clip.link, clip); continue; }
        if ((first.kind ?? 'midi') !== (clip.kind ?? 'midi')) { delete clip.link; continue; }
        clip.notes = first.notes;
        if (isAuto(clip)) clip.points = first.points;
        if (isAudio(clip)) clip.audio = first.audio;
    }
    for (const link of new Set(song.clips.map((c) => c.link).filter(Boolean))) repairLink(song, link);
    for (const clip of song.clips) {
        if (clip.link) clip.color = getClip(song, clip.link).color;
    }
    // older projects placed clips freely: put every clip on a lane, moving it down when it would overlap
    const placed = [];
    for (const clip of song.clips) {
        if (isIdea(clip)) continue;
        while (placed.some((c) => c.y === clip.y && c.start < clip.start + clip.length - 1e-9 && clip.start < c.start + c.length - 1e-9)) clip.y += LANE_H;
        placed.push(clip);
    }
    song.nextId = Math.max(num(s.nextId, 1), ...song.clips.map((c) => c.id + 1), 1);
    song.selected = song.clips.some((c) => c.id === s.selected) ? s.selected : nearestClip(song)?.id ?? null;
    setRestart(song, s.restart);
    for (const key of ['mutes', 'solos']) {
        if (Array.isArray(s[key])) for (const l of s[key]) if (Number.isInteger(l) && l >= 0) setLaneFlag(song, key, l, true);
    }
    return song;
}

// ---- lane mute / solo ----
export const laneOf = (clip) => Math.round(clip.y / LANE_H);
const laneFlag = (song, key, lane) => song[key]?.includes(lane) ?? false;
export const laneMuted = (song, lane) => laneFlag(song, 'mutes', lane);
export const laneSoloed = (song, lane) => laneFlag(song, 'solos', lane);
export const clipMuted = (song, clip) => laneMuted(song, laneOf(clip));
// a lane is heard unless it is muted, or other lanes are soloed and it is not
export const laneSilent = (song, lane) => laneMuted(song, lane) || (song.solos?.length > 0 && !laneSoloed(song, lane));
export const clipSilent = (song, clip) => isIdea(clip) || laneSilent(song, laneOf(clip));
// key: 'mutes' | 'solos'; returns true when the lane changed
export function setLaneFlag(song, key, lane, on) {
    if (laneFlag(song, key, lane) === on) return false;
    const list = (song[key] ?? []).filter((l) => l !== lane);
    if (on) list.push(lane);
    song[key] = list.sort((a, b) => a - b);
    return true;
}
export const setLaneMute = (song, lane, on) => setLaneFlag(song, 'mutes', lane, on);
export const setLaneSolo = (song, lane, on) => setLaneFlag(song, 'solos', lane, on);

// The lane y (px) nearest to y.
export const laneY = (y) => Math.max(0, Math.round(y / LANE_H)) * LANE_H;
// Idea storage (above the first lane, see the header): free y, the whole clip above lane 0.
export const isIdea = (clip) => clip.y < 0;
export const ideaY = (y) => Math.min(-LANE_H, clean(y));

export const getClip = (song, id) => song.clips.find((c) => c.id === id) ?? null;

// The TimeLine always has a clip selected while it has clips: the clip nearest to `at` (a clip or
// { start, y }; default the start of the first lane), lanes before idea storage.
export function nearestClip(song, at = { start: 0, y: 0 }) {
    const cost = (c) => [isIdea(c) !== isIdea(at) ? 1 : 0, Math.abs(c.start - at.start), Math.abs(c.y - at.y)];
    const less = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    let best = null;
    for (const c of song.clips) if (!best || less(cost(c), cost(best)) < 0) best = c;
    return best;
}

// A new project's song: one empty bar of 4/4 at the start, selected, so the piano roll shows it.
export function newSong() {
    const song = emptySong();
    song.selected = addClip(song).id;
    return song;
}

export function addClip(song, { start = 0, y = 0, length = BAR, target = null } = {}) {
    const id = song.nextId++;
    const color = MODULE_COLOR_PALETTE[Math.floor(Math.random() * MODULE_COLOR_PALETTE.length)];
    const clip = { id, name: 'Clip', start, length, y, target, color, notes: [] };
    song.clips.push(clip);
    return clip;
}

export function addAutoClip(song, { start = 0, y = 0, length = BAR, target = null, controller = 0 } = {}) {
    const clip = addClip(song, { start, y, length, target });
    clip.name = 'Automation';
    clip.kind = 'auto';
    clip.controller = controller;
    clip.points = [];
    return clip;
}

export function addAudioClip(song, { start = 0, y = 0, target = null, audio, name = 'Audio' } = {}) {
    const content = normalizeAudioContent({ ...audio, offset: audio?.offset ?? 0 });
    const clip = addClip(song, { start, y, length: content.span, target });
    clip.name = name;
    clip.kind = 'audio';
    clip.audio = content;
    return clip;
}

export function setAudioClipAsset(clip, id) {
    if (!isAudio(clip) || !isRecordingId(id)) throw new Error('Invalid audio clip asset');
    clip.audio.id = id;
}

// ---- velocity curves ----
const velsOf = (n) => {
    const vels = normalizePoints(n.vels).filter((p) => p.t > 1e-9);
    return vels.length ? { vels } : {};
};

// All points of a note's velocity curve, the start point (note.vel) first.
export const notePoints = (note) => [{ t: 0, v: note.vel, r: 0 }, ...(note.vels ?? [])];

// A new note drawn in the piano roll: its velocity curve gets an ordinary point at the note end
// (same value as the start), so a line drawn in the velocity strip can ramp each note.
export const withVelEnd = (note) => ({ ...note, vels: [{ t: note.length, v: note.vel, r: 0 }] });

// Velocity points after a length change from `from` to `to`: a point at the old end follows the
// end; points the shorter note swallows (at or after the new end) give way to it.
export function velsForLength(vels, from, to) {
    const i = vels?.findIndex((p) => Math.abs(p.t - from) <= 1e-9) ?? -1;
    if (i < 0) return vels;
    return [...vels.filter((p, j) => j !== i && p.t < to - 1e-9), { ...vels[i], t: to }];
}

// Velocity of a note t quarters after its start.
export function noteVelAt(note, t) {
    if (!note.vels?.length) return note.vel;
    return clamp01(sampleAt(curvePolyline(notePoints(note).map((p) => ({ x: p.t, y: p.v, r: p.r }))), t));
}

// ---- pitch bends ----
export const BEND_MAX = 48; // semitones a bend point may lie away from the note's pitch
export function normalizeBends(list) {
    return (Array.isArray(list) ? list : [])
        .filter((p) => Number.isFinite(p?.t) && p.t > 1e-9 && Number.isFinite(p.d))
        .map((p) => ({ t: p.t, d: Math.min(BEND_MAX, Math.max(-BEND_MAX, p.d)), r: clamp01(+p.r || 0) }))
        .sort((a, b) => a.t - b.t);
}
const bendsOf = (n) => {
    const bends = normalizeBends(n.bends);
    return bends.length ? { bends } : {};
};

// All points of a note's bend curve as { t, d, r }, the start point (offset 0) first.
export const bendPoints = (note) => [{ t: 0, d: 0, r: 0 }, ...(note.bends ?? [])];

// Dense polyline [t0, d0, t1, d1, ...] of a note's bend offset (null without bends).
export function bendPolyline(note) {
    if (!note.bends?.length) return null;
    return curvePolyline(bendPoints(note).map((p) => ({ x: p.t, y: p.d, r: p.r })));
}

// Sounding pitch of a note t quarters after its start (0..PITCH_MAX).
export function notePitchAt(note, t, poly = bendPolyline(note)) {
    if (!poly) return note.pitch;
    return Math.min(PITCH_MAX, Math.max(0, note.pitch + sampleAt(poly, t)));
}

// One shared curve (absolute clip times) through the velocity curves of several notes: every
// note contributes its points up to its end; points at the same time are averaged. Notes that all
// have the same constant velocity (and no curve points) give a single point.
export function groupVelCurve(notes) {
    if (!notes.length) return [];
    const byT = new Map();
    for (const n of notes) {
        const pts = notePoints(n).filter((p) => p.t <= n.length + 1e-9);
        if (pts.length < notePoints(n).length) pts.push({ t: n.length, v: noteVelAt(n, n.length), r: 0 });
        for (const p of pts) {
            const t = clean(n.start + p.t);
            const e = byT.get(t) ?? { t, v: 0, r: 0, k: 0 };
            e.v += p.v; e.r = Math.max(e.r, p.r); e.k++;
            byT.set(t, e);
        }
    }
    const pts = [...byT.values()].sort((a, b) => a.t - b.t).map((e) => ({ t: e.t, v: e.v / e.k, r: e.r }));
    pts[0].r = 0;
    if (!notes.some((n) => n.vels?.length) && pts.every((p) => Math.abs(p.v - pts[0].v) < 1e-9)) return [pts[0]];
    return pts;
}

// Make every note follow a shared curve (absolute clip times, see groupVelCurve): its start
// velocity is the curve value there, curve points inside the note are copied, and where the curve
// keeps changing after the note's last inner point the value at the note end is added.
export function applyVelCurve(notes, points) {
    if (!points.length) return;
    const poly = curvePolyline(points.map((p) => ({ x: p.t, y: p.v, r: p.r })));
    const at = (t) => clamp01(sampleAt(poly, t));
    const last = points[points.length - 1].t;
    for (const n of notes) {
        const end = n.start + n.length;
        n.vel = at(n.start);
        const vels = points
            .filter((p) => p.t > n.start + 1e-9 && p.t <= end + 1e-9)
            .map((p) => ({ t: clean(p.t - n.start), v: p.v, r: p.r }));
        const lastInner = vels.length ? n.start + vels[vels.length - 1].t : n.start;
        if (last > end + 1e-9 && end - lastInner > 1e-9) {
            const v = at(end);
            const prev = vels.length ? vels[vels.length - 1].v : n.vel;
            if (Math.abs(v - prev) > 1e-6) vels.push({ t: n.length, v, r: 0 });
        }
        if (vels.length) n.vels = vels;
        else delete n.vels;
    }
}

// Snap velocities onto a straight line from a = {t, v} to b = {t, v} (absolute clip times): every
// note start and velocity curve point whose time the line spans takes the line's value there.
// Returns whether any note changed.
export function applyVelLine(notes, a, b) {
    const [p, q] = a.t <= b.t ? [a, b] : [b, a];
    const inside = (t) => t >= p.t - 1e-9 && t <= q.t + 1e-9;
    const at = (t) => clamp01(q.t - p.t > 1e-9 ? p.v + ((q.v - p.v) * (t - p.t)) / (q.t - p.t) : q.v);
    let changed = false;
    for (const n of notes) {
        if (inside(n.start) && at(n.start) !== n.vel) { n.vel = at(n.start); changed = true; }
        if (!n.vels?.some((pt) => inside(n.start + pt.t) && at(n.start + pt.t) !== pt.v)) continue;
        n.vels = n.vels.map((pt) => (inside(n.start + pt.t) ? { ...pt, v: at(n.start + pt.t) } : pt));
        changed = true;
    }
    return changed;
}

// ---- automation ----
export function normalizePoints(list) {
    return (Array.isArray(list) ? list : [])
        .filter((p) => Number.isFinite(p?.t) && Number.isFinite(p.v))
        .map((p) => ({ t: p.t, v: clamp01(p.v), r: clamp01(+p.r || 0) })) // t < 0: trimmed off the start, still shapes the curve
        .sort((a, b) => a.t - b.t);
}

// Index where a point at time t goes (after points at the same time).
export const pointIndex = (points, t) => {
    let i = 0;
    while (i < points.length && points[i].t <= t) i++;
    return i;
};

// Dense polyline [t0, v0, t1, v1, ...] of an automation clip (null without points).
export function autoPolyline(clip) {
    const pts = clip.points ?? [];
    if (!pts.length) return null;
    return curvePolyline(pts.map((p) => ({ x: p.t, y: p.v, r: p.r })));
}

// Automation value (0..1) at time t inside the clip, null when the clip has no points.
export function autoValue(clip, t, poly = autoPolyline(clip)) {
    return poly ? clamp01(sampleAt(poly, t)) : null;
}

// Automation clips covering song time q (start <= q < end) that have points: [{ clip, value }]
export function automationAt(song, q) {
    const out = [];
    for (const clip of song.clips) {
        if (!isAuto(clip) || q < clip.start || q >= clip.start + clip.length) continue;
        const value = autoValue(clip, q - clip.start);
        if (value !== null) out.push({ clip, value });
    }
    return out;
}

// Standalone copy with its own notes (same name: no "copy copy copy" chains).
export function duplicateClip(song, clip) {
    const id = song.nextId++;
    const copy = { ...structuredClone(clip), id };
    delete copy.link;
    song.clips.push(copy);
    return copy;
}

// ---- .clip files: clips saved to disk (TimeLine menu "Save Clip…" / "Load Clip…") ----
// JSON text: { format: 'philsynth-clip', version, clips }. The clips are standalone copies (no link)
// placed relative to the earliest / top one; targetType is the type of the module a clip played
// (module numbers differ per project) so loading can pick a module of the same type.
export { CLIP_FORMAT };
export function clipFileText(clips, typeOf = () => null) {
    if (clips.some(isAudio)) throw new Error('Audio clips cannot yet be saved as .clip files');
    const t0 = Math.min(...clips.map((c) => c.start));
    const y0 = Math.min(...clips.map((c) => c.y));
    const saved = clips.map((c) => {
        const copy = structuredClone(c);
        delete copy.id;
        delete copy.link;
        copy.start = c.start - t0;
        copy.y = c.y - y0;
        const type = c.target === null ? null : typeOf(c.target);
        if (type) copy.targetType = type;
        return copy;
    });
    return jsonFileText({ format: CLIP_FORMAT, version: 1, clips: saved });
}
// -> validated clips (ids are placeholders: add them with duplicateClip), each with its targetType
export function parseClipFile(text) {
    const data = JSON.parse(text);
    if (!isFormat(data?.format, CLIP_FORMAT) || !Array.isArray(data.clips)) throw new Error('not a PHILSYNTH .clip file');
    const raw = data.clips.filter((c) => c && typeof c === 'object');
    if (!raw.length) throw new Error('the file has no clips');
    if (raw.some(isAudio)) throw new Error('Audio clips cannot yet be loaded from .clip files');
    const clips = normalizeSong({ clips: raw.map(({ link, ...c }) => c) }).clips;
    clips.forEach((c, i) => { c.targetType = typeof raw[i].targetType === 'string' ? raw[i].targetType : null; });
    return clips;
}

// All clips of a clip's linked group (itself included; just [clip] when it is not linked).
export const linkedClips = (song, clip) => (clip?.link ? song.clips.filter((c) => c.link === clip.link) : clip ? [clip] : []);
export const isLinked = (song, clip) => linkedClips(song, clip).length > 1;
// The source of a linked group (null for a standalone clip) / a clone that is not the source.
export const linkSource = (song, clip) => (isLinked(song, clip) ? getClip(song, clip.link) : null);
export const isClone = (song, clip) => isLinked(song, clip) && clip.link !== clip.id;

// Linked clone: shares the notes (or automation points) of `clip`, see the header.
export function cloneClip(song, clip) {
    if (!clip.link) clip.link = clip.id;
    const id = song.nextId++;
    const copy = { ...clip, id };
    song.clips.push(copy);
    return copy;
}

// After clips left a group: a group of one is no longer linked; a group without its source
// promotes its earliest clip.
function repairLink(song, link) {
    if (!link) return;
    const rest = song.clips.filter((c) => c.link === link);
    if (rest.length === 1) delete rest[0].link;
    if (rest.length < 2 || rest.some((c) => c.id === link)) return;
    const source = [...rest].sort((a, b) => a.start - b.start || a.y - b.y || a.id - b.id)[0];
    for (const c of rest) c.link = source.id;
}

// Turn a linked clone into a standalone clip with its own copy of the notes.
export function detachClip(song, clip) {
    if (!clip?.link) return false;
    const link = clip.link;
    delete clip.link;
    clip.notes = clip.notes.map((n) => ({ ...n }));
    if (clip.points) clip.points = clip.points.map((p) => ({ ...p }));
    if (clip.audio) clip.audio = { ...clip.audio };
    repairLink(song, link);
    return true;
}

export function removeClip(song, id) {
    const i = song.clips.findIndex((c) => c.id === id);
    if (i < 0) return false;
    const [clip] = song.clips.splice(i, 1);
    if (song.selected === id) song.selected = nearestClip(song, clip)?.id ?? null;
    repairLink(song, clip.link);
    return true;
}

// Move the left edge of a clip to `newStart` keeping its end and the notes' song positions.
export function trimClipStart(clip, newStart, original = clip) {
    const end = original.start + original.length;
    const delta = newStart - original.start;
    const audioOffset = original.audio?.offset;
    clip.start = newStart;
    clip.length = clean(end - newStart);
    clip.notes.forEach((n, i) => (n.start = clean(original.notes[i].start - delta)));
    clip.points?.forEach((p, i) => (p.t = clean(original.points[i].t - delta)));
    if (isAudio(clip)) clip.audio.offset = clean(audioOffset + delta);
}

// Time stretch: the clip's content (notes with their velocity / bend curves, automation points)
// scaled by `factor` from `original` (a copy of the clip before the stretch). Positions and lengths
// of the clips themselves are up to the caller.
export function stretchClip(clip, original, factor) {
    const k = (t) => clean(t * factor);
    const curve = (list) => list?.map((p) => ({ ...p, t: k(p.t) }));
    clip.notes.forEach((n, i) => {
        const o = original.notes[i];
        n.start = k(o.start);
        n.length = k(o.length);
        if (o.vels) n.vels = curve(o.vels);
        if (o.bends) n.bends = curve(o.bends);
    });
    clip.points?.forEach((p, i) => (p.t = k(original.points[i].t)));
    if (isAudio(clip)) {
        clip.audio.span = k(original.audio.span);
        clip.audio.offset = k(original.audio.offset);
    }
}

// Consolidation combines MIDI clips only, regardless of lane or destination.
export function canConsolidate(song, clips) {
    return clips.length >= 2 && clips.every((c) => song.clips.includes(c) && !isAuto(c) && !isAudio(c));
}

// Keep note times and clip-end trimming; name, destination and preferred lane come from
// the first selected clip. A blocked lane moves downward, never shifting the notes in time.
export function consolidateClips(song, clips) {
    if (!canConsolidate(song, clips)) return null;
    const order = [...clips].sort((a, b) => a.start - b.start || a.id - b.id);
    const start = order[0].start;
    const end = Math.max(...order.map((c) => c.start + c.length));
    const merged = duplicateClip(song, clips[0]);
    merged.start = start;
    merged.length = clean(end - start);
    merged.notes = [];
    for (const c of order) {
        const dt = c.start - start;
        for (const n of c.notes) {
            if (n.start < -1e-9 || n.start >= c.length - 1e-9) continue; // not played
            merged.notes.push({ ...structuredClone(n), start: clean(n.start + dt), length: clean(Math.min(n.length, c.length - n.start)) });
        }
    }
    for (const c of order) removeClip(song, c.id);
    if (!isIdea(merged)) {
        while (song.clips.some((c) => c !== merged && !isIdea(c) &&
            c.y < merged.y + LANE_H && merged.y < c.y + LANE_H &&
            c.start < end - 1e-9 && start < c.start + c.length - 1e-9)) merged.y += LANE_H;
    }
    return merged;
}

// Split a clip at song time `at` (strictly inside it): the clip keeps the part before, a new
// standalone clip (same name, module) gets the rest. A linked clone is detached first so its
// group stays as it was. Notes still sounding at the cut end there. Returns the new clip or null.
export function splitClip(song, clip, at) {
    if (!(at > clip.start + 1e-9 && at < clip.start + clip.length - 1e-9)) return null;
    detachClip(song, clip);
    const right = duplicateClip(song, clip);
    trimClipStart(right, clean(at), clip);
    right.notes = right.notes.filter((n) => n.start >= -1e-9);
    clip.length = clean(at - clip.start);
    clip.notes = clip.notes.filter((n) => n.start < clip.length - 1e-9);
    return right;
}

export const songEnd = (song) => song.clips.reduce((m, c) => (isIdea(c) ? m : Math.max(m, c.start + c.length)), 0);
// Song playback ends at the last clip, rounded up to a whole bar.
export const loopEnd = (song) => {
    const end = songEnd(song);
    return end > 0 ? barCeil(song, end) : 0;
};


// Restart point (song.restart, quarters, or null): normal song playback (not the / clip loop)
// continues there when it reaches the end of the song, and stopping parks the playhead there
// instead of at the start of the selected clip. A restart point at time zero is no restart point.
export function setRestart(song, at) {
    song.restart = Number.isFinite(at) && at > 1e-9 ? clean(at) : null;
    if (song.restart === null) delete song.restart;
    return song.restart ?? null;
}

// Notes that start in [from, to) in song time. A note plays when it starts inside its clip;
// it is cut at the clip end.
export function notesStarting(song, from, to) {
    const out = [];
    for (const clip of song.clips) {
        if (clip.start >= to || clip.start + clip.length <= from) continue;
        for (const note of clip.notes) {
            if (note.start < 0 || note.start >= clip.length) continue;
            const start = clip.start + note.start;
            if (start < from || start >= to) continue;
            out.push({ clip, note, start, end: clip.start + Math.min(clip.length, note.start + note.length) });
        }
    }
    return out.sort((a, b) => a.start - b.start);
}

// Notes already sounding at q (started before q, ending after it): for note chasing when playback
// starts or jumps into the middle of a note, including notes trimmed at the clip's left edge.
export function notesSounding(song, q) {
    const out = [];
    for (const clip of song.clips) {
        if (clip.start > q || clip.start + clip.length <= q) continue;
        for (const note of clip.notes) {
            if (note.start >= clip.length) continue;
            const start = clip.start + note.start;
            const end = clip.start + Math.min(clip.length, note.start + note.length);
            if (start < q && end > q) out.push({ clip, note, start, end });
        }
    }
    return out.sort((a, b) => a.start - b.start);
}

// "bar.beat.cent" position display (1-based bar and beat, beats of the time signature there).
export function formatPos(q, song = null) {
    const seg = segAt(meter(song), q);
    const inSeg = q - seg.at; // negative before time zero: bar 0, -1, ...
    const k = Math.floor(inSeg / seg.len + 1e-9);
    const inBar = Math.max(0, inSeg - k * seg.len);
    const beat = Math.floor(inBar / seg.beat + 1e-9);
    const cent = Math.min(99, Math.floor(((inBar - beat * seg.beat) / seg.beat) * 100 + 1e-6));
    return `${seg.bar + k + 1}.${beat + 1}.${String(cent).padStart(2, '0')}`;
}
