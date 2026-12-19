// The editors sit above the patcher and TimeLine. Transport controls live on the
// upper divider; selected-clip / snap-grid controls remain on the lower divider.
// An automation clip shows the automation lane editor in place of the piano roll.
import { newNoteId } from '../modmidi.js';
import { heldPitches, onHeldChange } from '../midi.js';
import { getClip, isAudio, isAuto, setAudioClipAsset, SNAP_BASES, SNAP_NAMES, snapStep, formatPos, DEFAULT_VEL, meter, segAt, setSig, removeSig, linkedClips, normalizeSong, clipFileText, parseClipFile } from '../song.js';
import { saveTextFile, openTextFile, openMidiFile, openAudioClipFile } from '../filedialog.js';
import { parseMidiFile, midiTempoClip } from '../midiimport.js';
import { confirmDialog, sigDialog } from '../dialogs.js';
import { createPianoRoll } from './pianoroll.js';
import { createArranger } from './arranger.js';
import { createAutomationLane } from './automation.js';
import { createAudioEditor } from '../audioeditor/editor.js';
import { AudioAssets } from '../audioeditor/assets.js';
import { AudioRecorder } from '../audioeditor/recording.js';
import { paramsOf, fromNorm, controllerAt, controllerNumber } from '../params.js';
import { colorOf } from '../modcolor.js';
import { openClipColorDialog } from '../colordialog.js';
import { MidiRecorder } from './recording.js';
import { registerShortcutAction } from '../shortcuts.js';

// controller value as the panel shows it
const formatValue = (e, p, v) => (p.format ? p.format(v, e.values) : p.options ? p.options[v] : String(+v.toFixed(3)));
import { capture, clamp } from './surface.js';
import { createHoverToolbar } from './toolbar.js';

const NO_COLOR = '#8a8a92';

// engine: Engine (song, root patch); transport: Transport; getTarget(moduleNumber) -> instance;
// defaultTarget() -> module number for new clips; selectedTarget() -> module number (or null) a
// new clip plays before all else (the module selected in the patcher, see main.js);
// defaultAutoTarget() -> module number (or null) for new automation clips; onChange() after every edit.
// getSong() / getPatch(): the layer shown (a Patch has its own TimeLine for its own modules);
// default: the main song and patch. Call setLayer() after the shown layer changed.
export function createSequencer({ engine, transport, timelineDisplay = {}, pianorollPreferences = {}, automationPreferences = {}, audioEditorPreferences = {}, getAudioAssets = null, getSong = null, getPatch = null, getTarget, liveTarget = () => null, pitchOffset = () => 0, defaultTarget, selectedTarget = () => null, defaultAutoTarget = () => null, onChange, onSongChange = () => {}, undoHistory }) {
    const $ = (id) => document.getElementById(id);
    const seq = $('seq');
    const ui = {
        restart: $('seq-restart'), play: $('seq-play'), loop: $('seq-loop'), stop: $('seq-stop'), record: $('seq-record'),
        metronome: $('seq-metronome'), pos: $('seq-pos'), time: $('seq-time'), name: $('seq-name'), target: $('seq-target'),
        base: $('seq-snap-base'), div: $('seq-snap-div'), free: $('seq-free-time'),
        ctl: $('seq-ctl'), ctlField: $('seq-ctl-field'), targetField: $('seq-target-field'),
    };
    const song = () => getSong?.() ?? engine.song;
    const patch = () => getPatch?.() ?? engine.root;
    let layerVersion = 0;
    const clip = () => getClip(song(), song().selected);
    const entryOf = (id) => (id === null ? null : patch().modules.get(id) ?? null);
    // the module's name in the patcher: its custom name, else the default for its type
    const nameOf = (e) => e.name || (e.def.isOutput ? 'Output' : e.def.type === 'PATCH' ? 'Patch' : e.def.type);

    const ctx = {
        song,
        layerVersion: () => layerVersion,
        clip,
        transport,
        color: (c) => c.color ?? colorOf(entryOf(c.target)) ?? NO_COLOR,
        async setClipColor(clips, primary) {
            const owner = song();
            const affected = new Set(clips.flatMap((c) => linkedClips(owner, c)));
            const color = await openClipColorDialog(primary, colorOf(entryOf(primary.target)) ?? NO_COLOR, affected.size);
            if (color === undefined || song() !== owner) return;
            const live = new Set(clips.filter((c) => owner.clips.includes(c)).flatMap((c) => linkedClips(owner, c)));
            if (![...live].some((c) => c.color !== color)) return;
            for (const c of live) c.color = color;
            ctx.changed();
        },
        targetLabel(c) {
            if (c.target === null) return '→ none';
            const e = entryOf(c.target);
            if (!e) return `→ #${c.target} (missing)`;
            if (!isAuto(c)) return `→ #${c.target} ${nameOf(e)}`;
            const p = controllerAt(paramsOf(e), c.controller);
            return `→ #${c.target} ${nameOf(e)} · ${c.controller} ${p?.label ?? '(missing)'}`;
        },
        defaultTarget: () => selectedTarget() ?? (isAuto(clip()) || isAudio(clip()) ? null : clip()?.target) ?? defaultTarget(),
        defaultAutoTarget: () => defaultAutoTarget() ?? (isAuto(clip()) ? clip().target : null),
        // the controller an automation clip drives: { p, format(norm) } or null
        autoParam(c) {
            const e = entryOf(c?.target ?? null);
            const p = e ? controllerAt(paramsOf(e), c.controller) : null;
            if (!p) return null;
            return { p, format: (x) => formatValue(e, p, fromNorm(p, x)) };
        },
        // scroll: false keeps the TimeLine where it is (selection made in the TimeLine itself)
        select(id, { scroll = true } = {}) {
            song().selected = id;
            if (scroll) arranger.reveal(id);
            sync();
            onSongChange();
            onChange();
        },
        focusEditor() {
            layout.top = 1;
            layout.bottom = 1;
            applyLayout();
            const editor = isAudio(clip()) ? audioEditor : isAuto(clip()) ? lane : roll;
            editor.surface.cv.focus();
            onChange();
        },
        changed() {
            undoHistory?.record();
            if (!undoHistory) record();
            onSongChange();
            onChange();
            sync();
        },
        viewChanged: () => onChange(), // view-only changes are saved without an undo step
        live: () => { roll.redraw(); lane.redraw(); audioEditor.redraw(); }, // arranger drag in progress
        // insert / edit / remove the time signature that starts at `at` (a bar line)
        async editSig(at) {
            const sg = song();
            const existing = sg.sigs.find((x) => Math.abs(x.at - at) < 1e-9);
            const cur = existing ?? segAt(meter(sg), at);
            const r = await sigDialog({
                num: cur.num,
                den: cur.den,
                gridBeats: cur.gridBeats,
                title: existing ? 'Change time signature' : 'Insert time signature',
                where: `Starts at bar ${formatPos(at, sg).split('.')[0]} and lasts until the next change.`,
                canDelete: !!existing && at > 0,
            });
            if (!r) return;
            if (r === 'delete') removeSig(sg, at);
            else setSig(sg, at, r.num, r.den, r.gridBeats);
            undoHistory?.record();
            if (!undoHistory) record();
            onSongChange();
            onChange();
            sync();
        },
        // .clip files; the dialogs start in the folder clips were last saved to / loaded from
        async saveClips(clips) {
            const fileSafe = (n) => n.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Clip';
            const suggestedName = `${fileSafe(clips.length === 1 ? clips[0].name : 'Clips')}.clip`;
            try {
                const saved = await saveTextFile('clip', suggestedName, clipFileText(clips, (id) => entryOf(id)?.def.type ?? null));
                if (saved) $('status').textContent = `Saved ${clips.length} clip(s) to ${saved.name}.`;
            } catch (err) {
                $('status').textContent = `Save failed: ${err.message}`;
            }
        },
        // -> the file's clips (still to be added to the song) or null; each plays the module it
        // played before when that is still here, else the first module of the same type, else the
        // default target (note clips) / nothing (automation clips)
        async openClips() {
            let file;
            try {
                file = await openTextFile('clip');
                if (!file) return null;
                const clips = parseClipFile(file.text);
                const mods = [...patch().modules.values()];
                for (const c of clips) {
                    const same = (e) => e && (!c.targetType || e.def.type === c.targetType);
                    if (!same(entryOf(c.target))) c.target = (c.targetType && mods.find((e) => e.def.type === c.targetType)?.id) ?? (isAuto(c) ? null : defaultTarget());
                    delete c.targetType;
                }
                $('status').textContent = `Loaded ${clips.length} clip(s) from ${file.name}.`;
                return clips;
            } catch (err) {
                $('status').textContent = `Loading ${file?.name ?? 'the clip'} failed: ${err.message}`;
                return null;
            }
        },
        async openMidi() {
            let file;
            try {
                file = await openMidiFile();
                if (!file) return null;
                const importTempo = await confirmDialog('Import the MIDI tempo as Output BPM automation too?', {
                    title: 'Import MIDI tempo?', ok: 'Yes', cancel: 'No', focus: 'cancel',
                });
                const output = importTempo ? [...patch().modules.values()].find((entry) => entry.def.isOutput) : null;
                const params = output ? paramsOf(output) : [];
                const controller = params.findIndex((p) => p.id === 'bpm');
                if (importTempo && controller < 0) throw new Error('The Output BPM controller is unavailable');
                const param = params[controller];
                const result = parseMidiFile(file.data, file.name, importTempo
                    ? { importTempo: true, minBpm: param.min, maxBpm: param.max, bpmStep: param.drivenStep ?? param.step }
                    : {});
                if (importTempo) result.tempoClip = midiTempoClip(result, output.id, controller, param);
                return { ...result, name: file.name };
            } catch (err) {
                $('status').textContent = `MIDI import failed${file ? ` (${file.name})` : ''}: ${err.message}`;
                return null;
            }
        },
        midiImported(result) {
            const warning = result.warnings ? ` ${result.warnings} unmatched or zero-length note event(s) repaired or ignored.` : '';
            const clamped = result.clampedTempos ? ` ${result.clampedTempos} tempo(s) limited to the Output BPM range.` : '';
            $('status').textContent = `Imported ${result.clips.length} MIDI track(s)${result.tempoClip ? ' and tempo automation' : ''} from ${result.name}.${warning}${clamped}`;
        },
        midiImportCancelled() {
            $('status').textContent = 'MIDI import cancelled because the project or layer changed.';
        },
        async openAudio() {
            let chosen = null, imported = null;
            try {
                chosen = await openAudioClipFile();
                if (!chosen) return null;
                imported = await assets().importMedia(chosen.file);
                const { name, cleanup } = chosen;
                chosen = null;
                await cleanup();
                return { ...imported, name };
            } catch (error) {
                const failures = [error];
                if (chosen) {
                    try { await chosen.cleanup(); } catch (cleanupError) { failures.push(cleanupError); }
                }
                if (imported) {
                    try { await assets().discard(imported.id); } catch (cleanupError) { failures.push(cleanupError); }
                }
                $('status').textContent = `Audio import failed: ${failures.map((failure) => failure.message).join('; ')}`;
                return null;
            }
        },
        async discardAudio(result) {
            try {
                await assets().discard(result.id);
                $('status').textContent = 'Audio import cancelled because the project or layer changed.';
            } catch (error) {
                $('status').textContent = `Could not clean up cancelled audio import: ${error.message}`;
            }
        },
        audioImported(result) {
            $('status').textContent = `Imported audio from ${result.name}.`;
        },
        audioTarget() {
            const selected = selectedTarget();
            return patch().modules.get(selected)?.def.hasInput ? selected :
                [...patch().modules.values()].find((entry) => entry.def.isOutput && entry.def.hasInput)?.id ?? null;
        },
        audioBpm: () => patch().bpm,
        preview: {
            on(c, pitch, velocity = DEFAULT_VEL) {
                const inst = getTarget(c.target);
                if (!inst) return null;
                velocity = Math.max(0.1, velocity);
                engine.resume();
                const id = newNoteId();
                inst.noteOn(id, pitch + pitchOffset(), velocity);
                return { inst, id, velocity };
            },
            // the on-screen keyboard plays the live MIDI module (red MIDI marker in the patcher)
            key(pitch) {
                const inst = liveTarget();
                if (!inst) return null;
                engine.resume();
                const id = newNoteId();
                inst.noteOn(id, pitch + pitchOffset(), DEFAULT_VEL);
                return { inst, id, velocity: DEFAULT_VEL };
            },
            // micropitch drag: the sounding preview glides to the new pitch
            bend(h, pitch) { h?.inst.noteMod?.(h.id, pitch + pitchOffset(), h.velocity); },
            off(h) { h?.inst.noteOff(h.id); },
        },
    };

    // the piano roll only sees note clips, the lane only automation clips
    // live: a clip-length drag in the piano roll keeps the TimeLine in step
    // heldKeys: keys held on the MIDI device / computer keyboard light up blue on its keyboard
    const roll = createPianoRoll($('roll'), {
        ...ctx, pianorollPreferences, clip: () => (isAuto(clip()) || isAudio(clip()) ? null : clip()), live: () => arranger.redraw(), heldKeys: heldPitches,
        viewChanged: () => {
            const c = clip();
            if (c && !isAuto(c) && !isAudio(c)) c.editorView = roll.getView();
            onChange();
        },
    });
    onHeldChange(() => roll.redraw());
    const lane = createAutomationLane($('roll'), {
        ...ctx, automationPreferences, clip: () => (isAuto(clip()) ? clip() : null), live: () => arranger.redraw(),
        viewChanged: () => {
            const c = clip();
            if (isAuto(c)) c.editorView = lane.getView();
            onChange();
        },
    });
    let audioAssets = null;
    const audioError = (error) => { $('status').textContent = `Audio editor: ${error.message}`; };
    const assets = () => getAudioAssets?.() ?? (audioAssets ??= new AudioAssets({ onError: audioError }));
    const audioEditor = createAudioEditor($('roll'), {
        song,
        clip: () => (isAudio(clip()) ? clip() : null),
        audio: (c) => ({ frames: c.audio.frames, rate: c.audio.sampleRate, channels: c.audio.channels,
            revision: c.audio.id, span: c.audio.span, offset: c.audio.offset }),
        margin: () => audioEditorPreferences.marginSize ?? 200,
        color: ctx.color,
        readPeaks: (c, start, end, bins) => assets().peaks(c.audio.id, start, end, bins),
        async commitStroke(c, channel, points) {
            const owner = song(), content = c.audio, id = content.id;
            const edited = await assets().edit(id, channel, points);
            if (song() !== owner || !owner.clips.includes(c) || c.audio !== content || content.id !== id) {
                await assets().discard(edited.id);
                throw new Error('Audio edit cancelled because the clip changed');
            }
            setAudioClipAsset(c, edited.id);
            ctx.changed();
        },
        onError: audioError,
        viewChanged: () => {
            const c = clip();
            if (isAudio(c)) c.editorView = audioEditor.getView();
            onChange();
        },
    });
    const arranger = createArranger($('arranger'), { ...ctx, timelineDisplay });
    const recordState = () => {
        ui.record.classList.toggle('armed', recorder.armed);
        ui.record.setAttribute('aria-pressed', String(recorder.armed));
        const type = recorder === audioRecorder ? 'audio' : 'MIDI';
        ui.record.setAttribute('aria-label', recorder.armed ? `Disarm ${type} recording` : `Arm ${type} recording`);
        if (!frame) loop();
    };
    const midiRecorder = new MidiRecorder({
        transport, song, clip,
        onNotes: () => { onSongChange(); onChange(); roll.redraw(); arranger.redraw(); },
        onCommit: () => ctx.changed(),
        onState: recordState,
        onError: (message) => { $('status').textContent = message; },
    });
    const audioRecorder = new AudioRecorder({
        engine, transport, song, patch, assets, onCommit: () => ctx.changed(),
        onState: recordState, onError: (message) => { $('status').textContent = message; },
    });
    let recorder = midiRecorder;
    const defaultRollView = roll.getView();
    const defaultLaneView = lane.getView();
    const defaultAudioView = audioEditor.getView();
    const defaultArrangerView = arranger.getView();
    let viewClip = null;
    function restoreClipView() {
        const c = clip();
        if (c === viewClip) return;
        viewClip = c;
        if (isAudio(c)) audioEditor.setView({ ...defaultAudioView, ...c.editorView });
        else if (isAuto(c)) lane.setView({ ...defaultLaneView, ...c.editorView });
        else roll.setView({ ...defaultRollView, ...c?.editorView });
    }

    // ---- toolbar ----
    createHoverToolbar($('seq-bar'), $('seq-bar-content'));
    for (const b of SNAP_BASES) ui.base.add(new Option(SNAP_NAMES[b], b));

    function refreshTargets() {
        const c = clip();
        restoreClipView();
        const auto = isAuto(c);
        const audio = isAudio(c);
        const opts = [new Option('— none —', '')];
        for (const e of [...patch().modules.values()].sort((a, b) => a.id - b.id)) {
            if (audio ? e.def.hasInput : auto ? paramsOf(e).length : e.def.acceptsMidi) opts.push(new Option(`#${e.id} ${nameOf(e)}`, e.id));
        }
        if (c?.target !== null && c?.target !== undefined && !entryOf(c.target)) opts.push(new Option(`#${c.target} (missing)`, c.target));
        ui.target.replaceChildren(...opts);
        ui.target.value = c?.target ?? '';
        const color = c ? ctx.color(c) : NO_COLOR;
        $('workspace').style.setProperty('--clip-color', color);
        // automation: which controller of the target
        ui.ctlField.hidden = !auto;
        const where = patch() === engine.root ? 'main patch' : 'this Patch level';
        ui.targetField.title = audio ? `Audio destination (${where}) for selected audio clips` : auto ? `Module number (${where}) whose controller this automation clip drives` : `Module number (${where}) that plays the notes of all selected MIDI clips`;
        if (auto) {
            const e = entryOf(c.target);
            const params = e ? paramsOf(e) : [];
            const ctls = params.map((p, i) => new Option(`${controllerNumber(p, i)} · ${p.label}`, controllerNumber(p, i)));
            if (!controllerAt(params, c.controller)) ctls.push(new Option(`${c.controller} · (missing)`, c.controller));
            ui.ctl.replaceChildren(...ctls);
            ui.ctl.value = c.controller;
            ui.ctl.disabled = c.target === null;
        }
        roll.surface.cv.style.display = auto || audio ? 'none' : '';
        lane.setVisible(auto);
        audioEditor.surface.cv.style.display = audio ? '' : 'none';
    }

    const fmt = (v) => String(+v.toFixed(6));
    function sync() {
        recorder.update();
        if (!undoHistory) trackSong();
        const c = clip();
        for (const k of ['name', 'target']) ui[k].disabled = !c;
        if (document.activeElement !== ui.name) ui.name.value = c?.name ?? '';
        ui.base.value = song().snap.base;
        ui.div.value = song().snap.div;
        ui.div.title = `Grid step: ${fmt(snapStep(song().snap))} quarter notes`;
        ui.free.checked = song().snap.free === true;
        ui.free.disabled = isAuto(c) || isAudio(c);
        refreshTargets();
        showPos();
        roll.redraw();
        lane.redraw();
        audioEditor.redraw();
        arranger.redraw();
    }

    ui.name.addEventListener('input', () => {
        const c = clip();
        if (!c) return;
        for (const l of linkedClips(song(), c)) l.name = ui.name.value; // clones share their name
        arranger.redraw();
        onChange();
    });
    // The first click selects the whole name, so typing replaces it; clicks while editing place the caret.
    let selectOnUp = false;
    ui.name.addEventListener('pointerdown', () => { selectOnUp = document.activeElement !== ui.name; });
    ui.name.addEventListener('mouseup', (e) => {
        if (!selectOnUp) return;
        selectOnUp = false;
        if (ui.name.selectionStart !== ui.name.selectionEnd) return; // the user dragged a selection
        e.preventDefault();
        ui.name.select();
    });
    ui.name.addEventListener('focus', () => ui.name.select());
    ui.name.addEventListener('change', () => {
        undoHistory?.record();
        if (!undoHistory) record();
    });
    ui.target.addEventListener('change', () => {
        const c = clip();
        if (!c) return;
        const target = ui.target.value === '' ? null : +ui.target.value;
        const clips = isAuto(c) ? [c] : arranger.selectedClips().filter((l) => isAudio(l) === isAudio(c) && !isAuto(l));
        const linked = new Set(clips.flatMap((l) => linkedClips(song(), l)));
        for (const l of linked) { // clones share where they send to
            l.target = target;
            if (isAuto(l)) l.controller = 0;
        }
        ctx.changed();
    });
    ui.ctl.addEventListener('change', () => {
        const c = clip();
        if (!isAuto(c)) return;
        for (const l of linkedClips(song(), c)) l.controller = +ui.ctl.value;
        ctx.changed();
    });
    ui.base.addEventListener('change', () => { song().snap.base = +ui.base.value; ctx.changed(); });
    ui.free.addEventListener('change', () => {
        if (ui.free.checked) song().snap.free = true;
        else delete song().snap.free;
        ctx.changed();
    });
    ui.div.addEventListener('input', () => {
        const v = Math.round(+ui.div.value);
        if (!Number.isFinite(v) || v < 1) return;
        song().snap.div = Math.min(64, v);
        ctx.changed();
    });
    ui.div.addEventListener('change', () => sync()); // normalise what is shown
    // Enter / Escape in a field: back to the views (so Space plays again)
    for (const el of [ui.name, ui.div]) {
        el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') el.blur(); });
    }

    // Standalone sequencer consumers keep local undo; the app supplies a project-wide history.
    const history = { owner: null, stack: [], i: -1 };
    const HISTORY_MAX = 200;
    const snapshot = () => JSON.stringify({ ...song(), selected: null });
    function trackSong() {
        if (history.owner === song()) return;
        history.owner = song();
        history.stack = [snapshot()];
        history.i = 0;
    }
    function record() {
        trackSong();
        const snap = snapshot();
        if (snap === history.stack[history.i]) return;
        history.stack.length = history.i + 1;
        history.stack.push(snap);
        if (history.stack.length > HISTORY_MAX) history.stack.shift();
        history.i = history.stack.length - 1;
    }
    function travel(d) {
        trackSong();
        const j = history.i + d;
        if (j < 0 || j >= history.stack.length) return false;
        history.i = j;
        const keep = song().selected;
        const restored = normalizeSong(JSON.parse(history.stack[j]));
        restored.selected = getClip(restored, keep) ? keep : null;
        engine.song = history.owner = restored;
        onSongChange();
        onChange();
        sync();
        return true;
    }
    function onUndoKey(e) {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.target.closest?.('input, select, textarea')) return;
        const k = e.key.toLowerCase();
        if (k !== 'z' && !(k === 'y' && !e.shiftKey)) return;
        e.preventDefault();
        e.stopPropagation();
        if (recorder.take) transport.stop();
        const result = undoHistory ? undoHistory.travel(k === 'y' || e.shiftKey ? 1 : -1) : travel(k === 'y' || e.shiftKey ? 1 : -1);
        const label = k === 'y' || e.shiftKey ? 'Redo' : 'Undo';
        if (result && typeof result.then === 'function') {
            result.then((ok) => { $('status').textContent = ok ? label : 'Nothing to undo / redo.'; })
                .catch((err) => { $('status').textContent = `${label} failed: ${err.message}`; });
        } else $('status').textContent = result ? label : 'Nothing to undo / redo.';
    }
    seq.addEventListener('keydown', onUndoKey);
    $('seq-bar').addEventListener('keydown', onUndoKey);

    // ---- transport ----
    ui.metronome.addEventListener('mousedown', (e) => e.preventDefault());
    ui.metronome.onclick = () => {
        engine.resume();
        transport.setMetronome(!transport.metronome);
        ui.metronome.classList.toggle('playing', transport.metronome);
        ui.metronome.setAttribute('aria-pressed', String(transport.metronome));
    };
    ui.record.addEventListener('mousedown', (e) => e.preventDefault());
    ui.record.onclick = () => {
        engine.resume();
        stopArmed = false;
        const disarm = recorder.armed;
        if ((!disarm && transport.playing) || transport.countingIn) transport.stop();
        if (disarm) recorder.finish();
        else {
            recorder = audioRecorder.inputs().length ? audioRecorder : midiRecorder;
            recorder.arm();
        }
    };
    for (const [button, key] of [[ui.restart, ','], [ui.play, '.'], [ui.loop, '/'], [ui.stop, "'"]]) {
        button.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus (Space) where it is
        button.onclick = () => transportAction(key);
    }
    // stopping normal song playback returns to the restart point of the playing TimeLine (if set)
    const restartTo = () => (transport.playing && transport.clipId === null ? transport.getSong().restart ?? null : null);
    function togglePlay(fromPointer = false) {
        engine.resume();
        if (transport.playing) {
            // pausing parks the playhead at the restart point, else at the start of the selected clip
            transport.stop({ to: restartTo() ?? getClip(song(), song().selected)?.start ?? null });
            recorder.finish();
            return;
        }
        const editor = isAudio(clip()) ? audioEditor : isAuto(clip()) ? lane : roll;
        const pointerTime = fromPointer ? editor.getPointerTime() : null;
        if (pointerTime !== null) transport.seek(pointerTime);
        if (recorder.armed) { recorder.start(); return; }
        if (!transport.play() && !song().clips.length) {
            $('status').textContent = 'Nothing to play: double-click in the TimeLine to create a clip.';
        }
    }
    function playSong(fromStart = false) {
        engine.resume();
        if (recorder.armed) { recorder.start({ fromStart }); return; }
        if (!transport.play({ fromStart })) {
            $('status').textContent = 'Nothing to play: double-click in the TimeLine to create a clip.';
        }
    }
    let stopArmed = false; // the last transport shortcut was ' (stop): pressing it again is a panic
    function transportAction(key) {
        const panic = key === "'" && stopArmed && !transport.playing;
        stopArmed = key === "'";
        if (key === ' ') togglePlay(true);
        else if (panic) {
            engine.panic();
            $('status').textContent = 'Panic: all notes off, echo / reverb tails and other DSP state cleared.';
        } else if (key === "'") { transport.stop({ to: restartTo() }); recorder.finish(); }
        else if (key === '/') {
            engine.resume();
            if (recorder.armed) { recorder.start({ loop: true }); return; }
            if (!transport.playClip(song().selected, song())) $('status').textContent = 'Select a clip in the TimeLine to loop it.';
        } else playSong(key === ',');
    }
    window.addEventListener('keydown', (e) => {
        if (![' ', '/', "'", '.', ','].includes(e.key) || e.repeat || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.target.closest?.('input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"])')) return;
        e.preventDefault();
        transportAction(e.key);
    });
    registerShortcutAction({
        id: 'transport/toggle-play', label: 'Play / pause from pointer', keys: ['Space'],
        run: () => transportAction(' '),
    });
    let frame = 0;
    const loop = () => {
        frame = transport.playing || recorder.armed ? requestAnimationFrame(loop) : 0;
        recorder.update();
        // Changing duration reinterprets elapsed animation time; playback rate preserves its phase.
        const rate = transport.getBpm() / 120;
        for (const animation of ui.record.getAnimations?.() ?? []) {
            if (animation.animationName === 'record-pulse' && animation.playbackRate !== rate) {
                animation.updatePlaybackRate(rate);
            }
        }
        showPos();
        roll.redraw();
        lane.redraw();
        audioEditor.redraw();
        arranger.redraw();
    };
    transport.onState = () => {
        recorder.update();
        ui.play.classList.toggle('playing', transport.playing && transport.clipId === null);
        ui.loop.classList.toggle('playing', transport.playing && transport.clipId !== null);
        if (!frame) loop();
    };
    function showPos() {
        ui.pos.textContent = transport.countingIn
            ? `Count ${Math.min(transport.countIn.beats, Math.floor((transport.elapsed + transport.countIn.beats * transport.countIn.beat) / transport.countIn.beat) + 1)}`
            : formatPos(transport.pos, song());
        const bpm = transport.getBpm();
        const seconds = Number.isFinite(bpm) && bpm > 0 && Number.isFinite(transport.pos)
            ? Math.floor(Math.max(0, transport.pos) * 60 / bpm) : 0;
        ui.time.textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
        const looping = transport.loopClip ? (transport.clipSong === song() ? transport.loopClip() : null) : getClip(song(), transport.clipId);
        ui.pos.title = looping ? `Looping ${looping.name} (/ to restart, . for the song)` : 'Play position: bar.beat.hundredths';
    }

    // Boundaries are fractions of the workspace height excluding the two divider handles.
    const defaults = { top: 0.35, bottom: 0.75, panelWidth: 280, restoreTop: 0.35, restoreBottom: 0.75 };
    const layout = { ...defaults };
    const workspace = $('workspace');
    const controller = $('panel-split');
    const upper = $('seq-split');
    const lower = $('seq-hsplit');
    // Toolbars live on the dividers, so all three panes can collapse completely.
    const room = () => Math.max(0, (workspace.getBoundingClientRect?.().height ?? 0)
        - (upper.getBoundingClientRect?.().height ?? 0) - (lower.getBoundingClientRect?.().height ?? 0));
    function applyTracks() {
        const space = room();
        const max = Math.floor(space);
        const top = Math.min(max, Math.round(space * layout.top));
        const bottom = Math.min(max, Math.round(space * layout.bottom));
        workspace.style.setProperty('--roll-fr', `${top}px`);
        workspace.style.setProperty('--patch-fr', `${bottom - top}px`);
        workspace.style.setProperty('--arr-fr', '1fr');
    }
    function applyLayout() {
        document.body.classList.toggle('panel-collapsed', layout.panelWidth === 0);
        document.body.style.setProperty('--panel-width', `${Math.round(layout.panelWidth)}px`);
        applyTracks();
        workspace.classList.toggle('roll-collapsed', layout.top <= 1e-6);
        workspace.classList.toggle('patcher-collapsed', layout.top === layout.bottom);
        workspace.classList.toggle('arranger-collapsed', layout.bottom === 1);
        for (const [handle, value] of [[upper, layout.top], [lower, layout.bottom]]) {
            handle.setAttribute('aria-valuemin', '0');
            handle.setAttribute('aria-valuemax', '100');
            handle.setAttribute('aria-valuenow', String(Math.round(value * 100)));
        }
    }
    // S maximizes the patcher, then restores both surrounding panes to their saved positions.
    function toggleRoll() {
        if (layout.top !== 0 || layout.bottom !== 1) {
            layout.restoreTop = layout.top;
            layout.restoreBottom = layout.bottom;
            layout.top = 0;
            layout.bottom = 1;
        } else {
            const restorable = layout.restoreTop !== 0 || layout.restoreBottom !== 1;
            layout.top = restorable ? layout.restoreTop : defaults.top;
            layout.bottom = restorable ? layout.restoreBottom : defaults.bottom;
        }
        applyLayout();
        onChange();
    }
    function moveBoundary(boundary, value) {
        layout[boundary] = clamp(value, 0, 1);
        if (boundary === 'top') layout.bottom = Math.max(layout.bottom, layout.top);
        else layout.top = Math.min(layout.top, layout.bottom);
    }
    function saveLayout(start) {
        if (layout.top === 0 && layout.bottom === 1 && (start.top !== 0 || start.bottom !== 1)) {
            layout.restoreTop = start.top;
            layout.restoreBottom = start.bottom;
        }
        onChange();
    }
    // Field names and their label gaps drag the lower divider, without opening their controls.
    const grabs = (target) => {
        if (target?.closest?.('button, input, select, .spinbox')) return false;
        return !!(target?.closest?.('.seq-grab') || target?.closest?.('.seq-field')?.querySelector?.('.seq-grab'));
    };
    lower.addEventListener('click', (e) => { if (grabs(e.target)) e.preventDefault(); });
    for (const [handle, defaultBoundary] of [[controller, 'top'], [upper, 'top'], [lower, 'bottom']]) {
        handle.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || (!grabs(e.target) && e.target.closest?.('button, input, select, label, .spinbox'))) return;
            e.preventDefault();
            const space = room();
            const panelHandle = controller.getBoundingClientRect();
            const boundary = handle === controller
                ? (e.clientY < panelHandle.top + panelHandle.height / 2 ? 'top' : 'bottom')
                : defaultBoundary;
            const patcher = $('patcher').getBoundingClientRect();
            const available = Math.max(0, patcher.width - panelHandle.width);
            const panelStart = panelHandle.left - patcher.left;
            const start = { ...layout };
            const x0 = e.clientX;
            const y0 = e.clientY;
            let pending = false;
            const flushLayout = () => {
                if (!pending) return;
                pending = false;
                applyLayout();
            };
            capture(handle, e, (ev) => {
                const dx = ev.clientX - x0;
                layout.panelWidth = dx ? clamp(panelStart + dx, 0, available) : start.panelWidth;
                if (space > 0) moveBoundary(boundary, start[boundary] + (ev.clientY - y0) / space);
                // Keep every boundary collision, but lay out the DOM only once per frame.
                if (!pending) {
                    pending = true;
                    requestAnimationFrame(flushLayout);
                }
            }, () => { flushLayout(); saveLayout(start); });
        });
        if (handle === controller) continue;
        handle.addEventListener('keydown', (e) => {
            if (e.target !== handle || e.ctrlKey || e.metaKey || e.altKey || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            const start = { ...layout };
            const step = e.shiftKey ? 0.1 : 0.02;
            const value = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : layout[defaultBoundary] + (e.key === 'ArrowUp' ? -step : step);
            moveBoundary(defaultBoundary, value);
            applyLayout();
            saveLayout(start);
        });
    }
    applyLayout();
    new ResizeObserver(applyTracks).observe(workspace);

    // module changes in the shown layer update the target lists and clip colours
    const onModules = () => { refreshTargets(); showPos(); roll.redraw(); lane.redraw(); audioEditor.redraw(); arranger.redraw(); };
    let watched = null;
    function watchLayer() {
        if (watched === patch()) return;
        watched?.listeners.delete(onModules);
        watched = patch();
        watched.listeners.add(onModules);
    }
    watchLayer();

    return {
        recordArmed: () => recorder.armed,
        recordTarget: () => (recorder === midiRecorder && recorder.armed ? entryOf(clip()?.target ?? null) : null),
        recordMidi: (event) => recorder.input(event),
        redrawPianoroll: () => roll.redraw(),
        redrawAutomation: () => lane.redraw(),
        redrawAudio: () => audioEditor.redraw(),
        redrawTimeline: () => arranger.redraw(),
        // after a project was loaded
        reload({ preserveDividers = false } = {}) {
            const velW = roll.getView().velW;
            recorder.finish();
            layerVersion++;
            transport.stop();
            transport.seek(0);
            watchLayer();
            sync();
            if (preserveDividers) {
                roll.setView({ ...roll.getView(), velW });
                const c = clip();
                if (c && !isAuto(c) && !isAudio(c)) c.editorView = { ...c.editorView, velW };
            }
            onSongChange();
        },
        // the shown layer changed (entered / left a Patch): show its TimeLine
        setLayer() {
            recorder.finish();
            layerVersion++;
            watchLayer();
            sync();
        },
        viewState: () => ({ ...layout, layoutVersion: 2, roll: roll.getView(), lane: lane.getView(), arranger: arranger.getView() }),
        applyView(v) {
            if (v) {
                if (!Number.isFinite(v.top) && !Number.isFinite(v.bottom)
                    && (Number.isFinite(v.width) || Number.isFinite(v.split) || v.open === false)) {
                    // Migrate the old side-by-side layout, preserving each pane's share of the workspace.
                    const width = Number.isFinite(v.width) ? clamp(v.width, 0, 1) : 0.5;
                    const split = Number.isFinite(v.split) ? clamp(v.split, 0, 1) : 0.62;
                    const restore = Number.isFinite(v.restoreWidth) && v.restoreWidth > 0 ? clamp(v.restoreWidth, 0, 1) : width || 0.5;
                    v = { ...v,
                        top: v.open === false ? 1 : 1 - width,
                        bottom: v.open === false ? 1 : 1 - width * (1 - split),
                        restoreTop: 1 - restore,
                        restoreBottom: 1 - restore * (1 - split),
                    };
                }
                if (v.layoutVersion !== 2 && (Number.isFinite(v.top) || Number.isFinite(v.bottom))) {
                    // Swap the old top two panes while preserving their heights and timeline boundary.
                    const top = Number.isFinite(v.top) ? clamp(v.top, 0, 1) : 0.4;
                    const bottom = Math.max(top, Number.isFinite(v.bottom) ? clamp(v.bottom, 0, 1) : 0.75);
                    const restoreTop = Number.isFinite(v.restoreTop) ? clamp(v.restoreTop, 0, 1) : 0.4;
                    const restoreBottom = Math.max(restoreTop, Number.isFinite(v.restoreBottom) ? clamp(v.restoreBottom, 0, 1) : 0.75);
                    v = { ...v, top: bottom - top, bottom, restoreTop: restoreBottom - restoreTop, restoreBottom };
                }
                if (Number.isFinite(v.top)) layout.top = clamp(v.top, 0, 1);
                if (Number.isFinite(v.bottom)) layout.bottom = clamp(v.bottom, 0, 1);
                layout.bottom = Math.max(layout.top, layout.bottom);
                if (Number.isFinite(v.restoreTop)) layout.restoreTop = clamp(v.restoreTop, 0, 1);
                if (Number.isFinite(v.restoreBottom)) layout.restoreBottom = clamp(v.restoreBottom, 0, 1);
                layout.restoreBottom = Math.max(layout.restoreTop, layout.restoreBottom);
                if (Number.isFinite(v.panelWidth)) layout.panelWidth = Math.max(0, v.panelWidth);
            } else Object.assign(layout, defaults);
            applyLayout();
            restoreClipView();
            // no saved view (new project): scroll and zoom start over, showing the first clip
            roll.setView(v?.roll ?? defaultRollView);
            lane.setView(v?.lane ?? defaultLaneView);
            const c = clip();
            if (c?.editorView) {
                const editor = isAudio(c) ? audioEditor : isAuto(c) ? lane : roll;
                editor.setView({ ...(isAudio(c) ? defaultAudioView : isAuto(c) ? defaultLaneView : defaultRollView), ...c.editorView });
            }
            arranger.setView(v?.arranger ?? defaultArrangerView);
            sync();
        },
    };
}
