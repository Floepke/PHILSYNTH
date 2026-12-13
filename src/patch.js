import { getModule } from './modules/index.js';
import { FEEDBACK_MIN_IN_LOOP } from './modules/feedback.js';
import { INSTANCE_LIMIT_MESSAGE, mappedController } from './modules/patch.js';
import { fromNorm, paramsOf, controllerAt } from './params.js';
import { normalizeSong } from './song.js';
import { cleanColor } from './modcolor.js';

// Saved state is JSON data; AudioWorkletGlobalScope has no structuredClone.
const cloneState = (value) => typeof structuredClone === 'function'
    ? structuredClone(value) : JSON.parse(JSON.stringify(value));

// One patch = one "folder": modules, cables and a sink (where its Output module plays to).
// Module ids are unique per patch; id 0 is always the Output module.
// Controllers (params) are numbered 0.. in definition order; modulator modules (LFO) use
// control cables to drive controller number `outController` of the modules they connect to.
// All DSP runs in one engine graph on the audio thread (src/dsp/): modules create their nodes
// with host.dsp, and the modulation itself is applied there (see updateRoutes); the patch tells
// the graph which controllers each modulator drives and takes the reported values over as the
// controllers' real values (see drive()).
// Seed salt of one Patch instance (Instances > 1): instance k (0 = the edited one) of a patch
// whose runtime has salt `parent`. It encodes the whole instance path, so every instance at any
// nesting depth gets its own salt (0 only when every level is instance 0, i.e. as before);
// seeded modules (REVERB) mix it into their seed so no two instances generate the same numbers.
export const instanceSalt = (parent, k) => (parent * 17 + k) % 1000003;

// Custom module name: trimmed, at most 40 characters; '' = the default name.
export const MAX_NAME = 40;
export const cleanName = (name) => (typeof name === 'string' ? name.trim().slice(0, MAX_NAME) : '');

// DELAY is a dual source: one cable carries whichever signals its destination accepts.
export const cableSignals = (a, b) => ({
    audio: !!(!a.modulator && (!a.midiOut || a.audioMidi) && a.hasOutput && b.hasInput),
    midi: !!(a.midiOut && b.acceptsMidi),
});

// Passing out of a Patch: inside a Patch, MIDI cables (MULTIMIDI, STRUM, a Patch that sends notes;
// not DELAY, whose cable to the Output stays audio) and control cables (modulators with an Out
// Controller) may go into the Output. The Patch module outside then sends those notes / that
// modulation over its own cables, like a MULTIMIDI / LFO would: the inner modulator's Out
// Controller, Out Min and Out Max pick the controller of the modules the Patch is cabled to.
// At the top level the Output has no outside: a modulator there drives the Output's controllers.
// A MULTICTL (it picks controllers per module) also keeps driving the Output's own controllers.
const passesMod = (m) => !!m.def.modulator && !m.def.routeParams && !(m.def.audioThrough && m.values.mode > 0);

// Audio-through modulators select audio or controller output explicitly with Mode.
// In audio modes, incompatible destinations and cables closing audio loops stay inactive.

// Every extra PATCH instance (copy k >= 1) is a partition of its own: its DSP nodes may render on
// a worker thread (src/dsp/instancepool.js). Nested patches inside it belong to the same one.
let lastPart = 0;

export class PatchRuntime {
    constructor(engine, sink, salt = 0, part = 0, shared = new Map()) {
        this.engine = engine;
        this.sink = sink;
        this.salt = salt;
        this.part = part;
        this.shared = shared; // logical module resources shared by PATCH copies
        this.parent = null;
        this.parentEntry = null;
        this.watchers = new Set(); // called on any change inside (structure, controllers, nested patches)
        // what modules get as `host` in create(): nested patches inherit this runtime's salt
        this.host = { salt, dsp: engine.dsp, mics: engine.mics ?? null, createPatch: async (s, k = 0, resources) => {
            const child = await PatchRuntime.create(engine, s, instanceSalt(salt, k), k > 0 ? ++lastPart : part, resources);
            child.parent = this;
            return child;
        } };
        this.modules = new Map(); // id -> { id, def, inst, x, y, values }
        this.cables = []; // { from, to } module ids
        this.midiTargets = new Map(); // cable -> stable MIDI delivery endpoint
        this.audioLinks = new Set(); // cables out of an audio-through modulator that carry audio now
        this.reserved = new Set(); // ids claimed by inserts still being created
        this.listeners = new Set(); // called whenever modules/cables change
        this.midiLock = null; // module number live MIDI is locked onto in this layer (saved), or null
        this.outer = null; // set by the Patch module this runtime is inside of: what its Output passes out to
        this._song = null;
        this.tempoStep = 0.01;
    }

    // Every layer (a Patch's inside) has its own TimeLine: clips that play / automate modules of this
    // runtime, with its own meter and restart point. Playing from inside a Patch plays that layer at
    // its own Output BPM. The main patch's song is engine.song (saved at the project's top level).
    get song() {
        this._song ??= normalizeSong(null);
        return this._song;
    }

    set song(data) {
        this._song = normalizeSong(data);
    }

    // the layer's song as saved: only when it has something in it (selection is view state)
    songJSON() {
        const s = this._song;
        const plainSig = s?.sigs.length === 1 && s.sigs[0].num === 4 && s.sigs[0].den === 4;
        if (!s || !(s.clips.length || s.mutes.length || s.solos.length || Number.isFinite(s.restart) || !plainSig)) return null;
        const { selected, ...rest } = s;
        return cloneState(rest);
    }

    static async create(engine, sink, salt = 0, part = 0, shared) {
        const p = new PatchRuntime(engine, sink, salt, part, shared);
        await p.addModule('OUT', { id: 0, x: 560, y: 180 });
        return p;
    }

    get hasMultipleInstances() {
        return (this.parentEntry?.values.instances ?? 1) > 1 || !!this.parent?.hasMultipleInstances;
    }

    validateInstanceTree(data, multiple = this.hasMultipleInstances) {
        for (const m of data.modules) {
            if (m.type !== 'PATCH') continue;
            const copies = (m.values?.instances ?? 1) > 1;
            if (multiple && copies) throw new Error(`PATCH Instances: ${INSTANCE_LIMIT_MESSAGE}`);
            if (m.patch) this.validateInstanceTree(m.patch, multiple || copies);
        }
    }

    emit() {
        this.listeners.forEach((fn) => fn());
        this.changed();
    }

    changed() {
        if (this.dead) return;
        this.refreshRoutes();
        this.watchers.forEach((fn) => fn());
        this.engine.onChange?.();
        this.engine.syncPlayback?.();
    }

    // Lowest free module number. 0 is reserved for the Output module.
    lowestFreeId() {
        let id = 1;
        while (this.modules.has(id) || this.reserved.has(id)) id++;
        return id;
    }

    async addModule(type, { id, x = 0, y = 0, values, state, name, color } = {}) {
        const def = getModule(type);
        if (!def) throw new Error(`Unknown module type: ${type}`);
        this.validateInstanceTree({ modules: [{ type, values }] });
        if (id === undefined) id = this.lowestFreeId();
        else if (this.modules.has(id) || this.reserved.has(id)) throw new Error(`Module number ${id} is already taken`);
        this.reserved.add(id); // claim before awaiting so concurrent inserts can't get the same number
        let inst;
        const nodes = [];
        const dsp = this.engine.dsp.forModule?.(this.sink.h, this.salt, id) ?? this.host.dsp;
        const part = this.part;
        const shared = this.shared.get(id) ?? new Map();
        this.shared.set(id, shared);
        const host = {
            ...this.host,
            shared,
            createPatch: (sink, k = 0) => this.host.createPatch(sink, k, shared),
            dsp: {
                clockBatch: dsp.clockBatch,
                remoteNotes: dsp.remoteNotes,
                controlOnly: dsp.controlOnly,
                maxInstances: dsp.maxInstances,
                deferSync: dsp.deferSync,
                onClock: (fn) => dsp.onClock(fn),
                create(kind, opts) {
                    const node = part ? dsp.create(kind, opts, part) : dsp.create(kind, opts);
                    nodes.push({ h: node.h, kind });
                    return node;
                },
            },
        };
        try {
            inst = await def.create(this.engine.ctx, def, host);
        } finally {
            this.reserved.delete(id);
        }
        const entry = { id, def, inst, nodes, x, y, values: {}, color: cleanColor(color) }; // color: null = stock (see modcolor.js)
        if (!inst.onNoteEnd && inst.node?.tracksNotes) inst.onNoteEnd = (id, fn) => inst.node.onNoteEnd(id, fn);
        const label = cleanName(name);
        if (label) entry.name = label; // custom name shown on the module box (the panel keeps the type)
        inst.attach?.(entry, this); // e.g. a Patch mirrors its mapped inner controllers into entry.values
        // the DSP node whose kernel gets the controllers; reports their driven values back
        entry.ctl = inst.ctl ?? inst.node ?? inst.input ?? null;
        if (entry.ctl) {
            entry.ctl.onMod = (pid, v) => this.modulated(entry, pid, v);
            entry.ctl.onPlayback = (pid, v) => this.drive(entry, pid, v, true);
        }
        for (const p of def.params) {
            const value = values?.[p.id] ?? p.default;
            entry.values[p.id] = p.normalize ? p.normalize(value) : value;
            inst.validateParam?.(p.id, entry.values[p.id]);
            inst.setParam(p.id, entry.values[p.id]);
        }
        // module state that is not a controller (e.g. the WAVESHAPER curve); saved with the project
        if (def.defaultState) {
            entry.state = state ? def.normalizeState?.(state) ?? cloneState(state) : def.defaultState();
            inst.setState?.(entry.state);
            inst.restoreValues?.(values); // controllers that follow the state (MULTICTL route ranges)
        }
        inst.setBpm?.(this.bpm);
        if (def.modulator) {
            entry.modTargets = new Map(); // `${target id} ${controller id}` -> [target id, controller id] driven
            // (an Output that passes modulation out counts as the modules outside it, see controlTargets)
            inst.getTargets = () => this.cables.filter((c) => c.from === id).map((c) => this.modules.get(c.to)).filter(Boolean)
                .flatMap((t) => this.controlTargets(t, entry));
        }
        if (def.midiOut || inst.outSignals) {
            inst.getMidiTargets = () => this.cables.filter((c) => c.from === id)
                .filter((c) => {
                    const t = this.modules.get(c.to);
                    return t && this.signals(entry, t).midi;
                }).map((c) => this.midiTarget(c));
        }
        if (inst.patch) inst.patch.watchers.add(() => { inst.mirror?.(); this.changed(); });
        if (def.isOutput) inst.input.connect(this.sink);
        this.modules.set(id, entry);
        this.emit();
        return entry;
    }

    // Copy of a module with the same controller values (a Patch also gets a deep copy of its
    // contents). Cables are not copied. The Output module cannot be duplicated.
    async duplicate(id, { x, y } = {}) {
        const src = this.modules.get(id);
        if (!src || src.def.isOutput) return null;
        const copy = await this.addModule(src.def.type, { x: x ?? src.x + 30, y: y ?? src.y + 30, values: { ...src.values }, state: src.state, name: src.name, color: src.color });
        if (src.inst.patch && copy.inst.patch) {
            await copy.inst.patch.load(src.inst.patch.toJSON());
            copy.inst.resolveMaps?.();
        }
        return copy;
    }

    // Duplicate a group of modules, offset by (dx, dy). Cables between modules of the group are
    // copied too; the Output module is skipped. Returns the copies.
    async duplicateMany(ids, dx = 30, dy = 30) {
        const map = new Map(); // original id -> copy
        for (const id of [...ids].sort((a, b) => a - b)) {
            const src = this.modules.get(id);
            if (!src || src.def.isOutput) continue;
            map.set(id, await this.duplicate(id, { x: src.x + dx, y: src.y + dy }));
        }
        this.remapStates(map);
        for (const c of [...this.cables]) {
            if (map.has(c.from) && map.has(c.to)) this.connect(map.get(c.from).id, map.get(c.to).id);
        }
        return [...map.values()];
    }

    // Copies keep pointing at copies: module state that names module ids (MULTICTL routes) is
    // renumbered with `map` (original id -> new module) before the cables are copied.
    remapStates(map) {
        const ids = new Map([...map].map(([from, e]) => [from, e.id]));
        for (const e of map.values()) if (e.state && e.def.remapState) e.state = e.def.remapState(e.state, ids);
    }

    // Delete several modules at once (the Output module is skipped). Returns how many were removed.
    removeMany(ids) {
        return [...ids].filter((id) => this.removeModule(id)).length;
    }

    // Custom name shown on a module's box; empty restores the default (its type). Saved.
    rename(id, name) {
        const e = this.modules.get(id);
        if (!e) return false;
        const label = cleanName(name);
        if (label) e.name = label; else delete e.name;
        this.emit();
        return true;
    }

    // Custom colour of a module ('#rrggbb'); null / invalid restores its stock colour. Saved.
    // emit(): the TimeLine redraws its clips (they take the colour of the module they play).
    recolor(id, color) {
        const e = this.modules.get(id);
        if (!e) return false;
        const c = cleanColor(color);
        if (e.color === c) return true;
        e.color = c;
        this.emit();
        return true;
    }

    // ---- clipboard (patcher cut / copy / paste) ----
    // Plain data of a group of modules (the Output module is skipped): their settings, nested
    // patches and the cables between them. Independent of this patch, so it pastes into any level.
    copyMany(ids) {
        const set = new Set([...ids].filter((id) => this.modules.has(id) && id !== 0));
        if (!set.size) return null;
        const { modules, cables } = this.toJSON();
        return {
            modules: modules.filter((m) => set.has(m.id)),
            cables: cables.filter((c) => set.has(c.from) && set.has(c.to)),
        };
    }

    // Insert copied modules with new numbers; the group's top-left corner lands at (x, y).
    // Returns the new modules.
    async pasteMany(data, { x, y } = {}) {
        if (!data?.modules?.length) return [];
        this.validateInstanceTree(data);
        const left = Math.min(...data.modules.map((m) => m.x));
        const top = Math.min(...data.modules.map((m) => m.y));
        const dx = x === undefined ? 30 : x - left;
        const dy = y === undefined ? 30 : y - top;
        const map = new Map(); // copied id -> new module
        for (const m of [...data.modules].sort((a, b) => a.id - b.id)) {
            if (!getModule(m.type) || getModule(m.type).isOutput) continue;
            const e = await this.addModule(m.type, { x: Math.round(m.x + dx), y: Math.round(m.y + dy), values: m.values, state: m.state, name: m.name, color: m.color });
            if (m.patch && e.inst.patch) {
                await e.inst.patch.load(m.patch);
                e.inst.resolveMaps?.();
            }
            map.set(m.id, e);
        }
        this.remapStates(map);
        for (const c of data.cables ?? []) {
            if (map.has(c.from) && map.has(c.to)) this.connect(map.get(c.from).id, map.get(c.to).id);
        }
        return [...map.values()];
    }

    get bpm() {
        return this.modules.get(0)?.values.bpm ?? 120;
    }

    // Global Transpose + Cents of this level's Output in semitones: added to every note entering the
    // project (clips, MIDI device, keyboards) while this level is the current one
    get pitchOffset() {
        const v = this.modules.get(0)?.values;
        return (v?.transpose ?? 0) + (v?.cents ?? 0) / 100;
    }

    setParam(id, key, value) {
        const e = this.modules.get(id);
        const normalize = e.def.params.find((p) => p.id === key)?.normalize;
        if (normalize) value = normalize(value);
        // controllers that follow this one (e.g. OSC Decay <-> Release with Sustain at 0)
        const linked = e.def.linked?.(e.values, key, value, e.def.params) ?? {};
        for (const [k, v] of [[key, value], ...Object.entries(linked)]) e.inst.validateParam?.(k, v);
        for (const [k, v] of [[key, value], ...Object.entries(linked)]) {
            e.values[k] = v;
            e.inst.setParam(k, v); // a modulated controller is re-applied (and reported) by the engine graph
        }
        if (e.def.isOutput && key === 'bpm') this.modules.forEach((m) => m.inst.setBpm?.(value));
        if (e.def.audioThrough && key === 'mode') {
            this.syncAllThrough();
            this.emit();
            this.engine.onRoutingChange?.();
            return;
        }
        this.changed();
    }

    // Replace a module's state (see addModule). Saved, mirrored to Patch instance copies.
    setState(id, state) {
        const e = this.modules.get(id);
        if (!e?.def.defaultState) return;
        e.state = e.def.normalizeState?.(state) ?? cloneState(state);
        e.inst.setState?.(e.state);
        this.changed();
    }

    // ---- modulation: LFO, ADSR, VELO2CTL, SOUND2CTL and MULTICTL cables, automation clips ----
    // A modulation source moves the controller for real: its value changes (the panel shows it) and
    // stays when the source stops, and it is saved with the project. It is no undo step, though.
    // The engine graph applies a modulator's value to the controllers in its route list on the audio
    // thread (Out Min/Out Max/Amplitude mapping, see src/dsp/graph.js) and reports it back; here we
    // keep those lists in sync with the cables and Out Controller.
    refreshRoutes() {
        for (const m of this.modules.values()) {
            if (m.def.modulator) this.updateRoutes(m);
            else if (m.inst.patch) {
                // the modulators inside drive modules of this patch: their routes follow our cables
                for (const rt of [m.inst.patch, ...(m.inst.clones ?? [])]) rt.refreshRoutes();
                this.updatePassOut(m);
            }
        }
    }

    // Whether this patch's Output passes notes / modulation out (it is inside a Patch module).
    get passesOut() {
        return !!this.outer;
    }

    // What a cable from module `a` to module `b` carries: { audio, midi, mod }. A Patch module
    // carries what its inside sends into its Output (see passesMod above).
    signals(a, b) {
        if (a.def.audioThrough) {
            if (!(a.values.mode > 0)) return { audio: false, midi: false, mod: paramsOf(b).length > 0 };
            const c = this.cables.find((q) => q.from === a.id && q.to === b.id);
            return { audio: c ? this.audioLinks.has(c) : this.wantsAudio(a, b), midi: false, mod: false };
        }
        const s = cableSignals(a.def, b.def);
        const out = a.inst.outSignals?.();
        const passing = b.def.isOutput && this.passesOut;
        const midiOut = (a.def.midiOut && !a.def.audioMidi) || out?.midi;
        return {
            audio: s.audio,
            midi: s.midi || !!(midiOut && (b.def.acceptsMidi || passing)),
            mod: a.def.modulator ? paramsOf(b).length > 0 : !!(out?.mod && (paramsOf(b).length > 0 || passing)),
        };
    }

    // Audio output does not depend on an input already being connected.
    wantsAudio(m, t) {
        return !!(m.def.audioThrough && m.values.mode > 0 && t?.def.hasInput && !this.reaches(t.id, m.id));
    }

    // Mode changes reroute existing cables without falling back to controller modulation.
    syncThrough(m, seen = new Set()) {
        if (!m?.def.audioThrough || seen.has(m)) return;
        seen.add(m);
        for (const c of this.cables) {
            if (c.from !== m.id) continue;
            const t = this.modules.get(c.to);
            const audio = this.wantsAudio(m, t);
            if (audio === this.audioLinks.has(c)) continue;
            if (audio) { this.audioLinks.add(c); m.inst.node.connect(t.inst.input); }
            else { this.audioLinks.delete(c); m.inst.node.disconnect(t.inst.input); }
            this.syncThrough(t, seen);
        }
        this.updateRoutes(m);
    }

    syncAllThrough() {
        for (const m of [...this.modules.values()]) if (m.def.audioThrough) this.syncThrough(m);
    }

    // The modules a control cable from modulator `m` into module `t` drives: `t` itself, or inside a
    // Patch for the Output, the modules the Patch module is cabled to outside (and so on up).
    controlTargets(t, m) {
        if (!t.def.isOutput || !this.passesOut || (m && !passesMod(m))) return [t];
        return this.outer.targets();
    }

    // the Out Controller numbers of the modulators that pass their modulation out of this patch
    // (cabled into its Output, or into a Patch module inside that passes some out into it)
    passOutControllers() {
        const set = new Set();
        if (!this.passesOut) return set;
        for (const c of this.cables) {
            if (c.to !== 0 || this.audioLinks.has(c)) continue;
            const e = this.modules.get(c.from);
            if (!e) continue;
            if (passesMod(e)) set.add(e.values.outController | 0);
            else if (e.inst.patch) e.inst.patch.passOutControllers().forEach((k) => set.add(k));
        }
        return set;
    }

    // a Patch module `e` drives the controllers its inside passes out (see modulated / isDriven)
    updatePassOut(e) {
        const ctrls = e.inst.patch.passOutControllers();
        const driven = new Map();
        for (const c of this.cables) {
            if (c.from !== e.id || !ctrls.size) continue;
            const t = this.modules.get(c.to);
            if (!t || (t.def.isOutput && this.passesOut)) continue; // passed on up: driven out there
            const params = paramsOf(t);
            for (const k of ctrls) {
                const p = controllerAt(params, k);
                if (p) driven.set(`${t.id} ${p.id}`, [t.id, p.id]);
            }
        }
        e.modTargets = driven;
    }

    updateRoutes(m) {
        if (m.dead || !m.ctl) return;
        const controller = m.values.outController | 0;
        const driven = new Map(); // `${target id} ${controller id}` -> [target id, controller id]
        const list = [];
        for (const c of this.cables) {
            if (c.from !== m.id || this.audioLinks.has(c) || (m.def.audioThrough && m.values.mode > 0)) continue;
            const t = this.modules.get(c.to);
            if (!t?.ctl) continue;
            const passed = this.controlTargets(t, m);
            if (passed[0] !== t) {
                // into the Output inside a Patch: drive the modules outside instead (they are driven there)
                for (const o of passed) {
                    const p = controllerAt(paramsOf(o), controller);
                    if (p) list.push(...this.routesOf(o, p));
                }
                continue;
            }
            const params = paramsOf(t);
            // MULTICTL picks controllers per target (def.routeParams); others drive Out Controller
            const ps = m.def.routeParams
                ? m.def.routeParams(m, t).map((pid) => params.find((q) => q.id === pid))
                : [controllerAt(params, controller)];
            for (const p of ps) {
                if (!p) continue;
                driven.set(`${t.id} ${p.id}`, [t.id, p.id]);
                // MULTICTL: each route maps through its own range controllers too (lo / hi ids)
                const range = m.def.routeRange?.(m, t, p.id);
                list.push(...this.routesOf(t, p).map((r) => (range ? { ...r, ...range } : r)));
            }
        }
        const sig = JSON.stringify(list);
        if (sig !== m.routeSig) {
            m.routeSig = sig;
            m.ctl.routes(list);
        }
        m.modTargets = driven;
    }

    // Graph routes that modulate controller `p` of module `t`. A controller a Patch module maps to
    // controllers inside it (p.routes) is modulated right on those inner kernels, every instance.
    routesOf(t, p) {
        if (p.routes) return p.routes();
        return t?.ctl ? [{ to: t.ctl.h, id: p.id, min: p.min, max: p.max, scale: p.scale, step: p.drivenStep ?? p.step }] : [];
    }

    // routes of controller id `pid` of module `id` (used by a parent Patch, see routesOf)
    routesTo(id, pid) {
        const t = this.modules.get(id);
        const p = t && paramsOf(t).find((q) => q.id === pid);
        return p ? this.routesOf(t, p) : [];
    }

    // a modulator cable in this patch drives controller `pid` of module `tid`; `outside` also counts
    // a modulator on a parent Patch controller that is mapped to it
    isDriven(tid, pid, outside = false) {
        for (const m of this.modules.values()) if (m.modTargets?.has(`${tid} ${pid}`)) return true;
        return outside && !!this.drivenFromOutside?.(tid, pid);
    }

    // report from the engine graph: controller `pid` of module `t` was driven to `v` (the kernel
    // already has it). Returns whether the value was accepted (driven).
    modulated(t, pid, v) {
        if (t.dead || this.dead || !this.isDriven(t.id, pid, true)) return false;
        this.drive(t, pid, v, true);
        return true;
    }

    // A modulation source sets controller `pid` of module `t` to `v` for real (see above).
    // `applied`: the DSP already has the value (reported by the graph).
    drive(t, pid, v, applied = false) {
        if (t.dead || this.dead) return;
        const normalize = t.def.params.find((p) => p.id === pid)?.normalize;
        if (normalize) v = normalize(v);
        if (t.values[pid] === v) return;
        t.inst.validateParam?.(pid, v);
        t.values[pid] = v;
        if (applied) t.inst.onModulated?.(pid, v);
        else if (!t.inst.driveParam?.(pid, v)) t.inst.setParam(pid, v);
        if (t.def.isOutput && pid === 'bpm') this.modules.forEach((m) => m.inst.setBpm?.(v));
        if (t.def.modulator && pid === 'outController') this.updateRoutes(t);
        if (t.def.audioThrough && pid === 'mode') {
            this.syncAllThrough();
            this.emit();
            this.engine.onRoutingChange?.();
        }
        this.engine.onDrive?.(t, pid, v);
        this.forward?.(t.id, pid, v); // a parent Patch shows it on its mapped controller
    }

    // drive() by module number
    driveId(id, pid, v) {
        const t = this.modules.get(id);
        if (t && pid in t.values) this.drive(t, pid, v);
    }

    // ---- automation clips (see song.js) ----
    // key = automation clip id; norm 0..1 over the controller range, or targetId null when the clip
    // ends (the controller keeps its last value).
    automate(key, targetId, controller, norm) {
        const t = targetId === null || norm === null ? null : this.modules.get(targetId);
        const p = t ? controllerAt(paramsOf(t), controller | 0) : null;
        if (!p) return false;
        this.drive(t, p.id, fromNorm(p.drivenStep === undefined ? p : { ...p, step: p.drivenStep }, norm));
        return true;
    }

    removeModule(id) {
        const e = this.modules.get(id);
        if (!e || e.def.isOutput) return false;
        this.cables.filter((c) => c.from === id || c.to === id).forEach((c) => this.disconnect(c, false));
        e.inst.destroy();
        e.dead = true;
        this.modules.delete(id);
        this.emit();
        return true;
    }

    reaches(from, to) {
        return this.feedbackOnPath(from, to) < Infinity;
    }

    // whether cable `c` passes sound or notes on (control cables don't; tremolo LFO cables carry sound)
    passesOn(c) {
        return !this.modules.get(c.from)?.def.modulator || this.audioLinks.has(c);
    }

    // The fewest FEEDBACK modules on any cable path from module `from` to module `to` (sound or
    // MIDI, not control), both ends counted; Infinity: no path. A cable to -> from closes a loop
    // over every such path, so a sound cable is allowed when this is at least FEEDBACK_MIN_IN_LOOP.
    feedbackOnPath(from, to) {
        const cost = (id) => (this.modules.get(id)?.def.feedback ? 1 : 0);
        const best = new Map([[from, cost(from)]]);
        const queue = [from]; // 0-1 breadth-first search: FEEDBACK modules cost 1, others 0
        while (queue.length) {
            const id = queue.shift();
            const d = best.get(id);
            for (const c of this.cables) {
                if (c.from !== id || !this.passesOn(c)) continue;
                const w = cost(c.to);
                if (d + w >= (best.get(c.to) ?? Infinity)) continue;
                best.set(c.to, d + w);
                if (w) queue.push(c.to);
                else queue.unshift(c.to);
            }
        }
        return best.get(to) ?? Infinity;
    }

    // true if a MIDI processor is cabled into this module
    hasMidiInput(id) {
        const target = this.modules.get(id);
        return !!target && this.cables.some((c) => c.to === id && this.signals(this.modules.get(c.from), target).midi);
    }

    midiTarget(cable) {
        if (!this.engine.midiCables) return this.modules.get(cable.to).inst;
        if (!this.midiTargets.has(cable)) {
            const target = this.modules.get(cable.to).inst;
            this.midiTargets.set(cable, {
                noteOn: (id, ...args) => {
                    const send = () => target.noteOn(id, ...args);
                    return this.engine.midiCables ? this.engine.midiCables.transmit(cable, id, send) : send();
                },
                noteMod: (...args) => target.noteMod(...args),
                noteOff: (...args) => target.noteOff(...args),
                onNoteEnd: target.onNoteEnd ? (id, fn) => target.onNoteEnd(id, fn) : undefined,
            });
        }
        return this.midiTargets.get(cable);
    }

    connect(fromId, toId) {
        const a = this.modules.get(fromId);
        const b = this.modules.get(toId);
        if (!a || !b || fromId === toId) return false;
        if (this.cables.some((c) => c.from === fromId && c.to === toId)) return false;
        const cable = { from: fromId, to: toId };
        if (a.def.modulator && this.wantsAudio(a, b)) {
            a.inst.node.connect(b.inst.input);
            this.audioLinks.add(cable);
        } else if (a.def.modulator) {
            if (a.def.audioThrough && a.values.mode > 0) return false;
            if (!paramsOf(b).length) return false; // control cable: target only needs controllers
        } else {
            const signals = this.signals(a, b);
            if (!signals.audio && !signals.midi && !signals.mod) return false;
            // a loop must be a pure sound loop through enough FEEDBACK modules (notes would circle forever)
            const loop = this.feedbackOnPath(toId, fromId);
            if (loop < Infinity && (signals.midi || loop < FEEDBACK_MIN_IN_LOOP)) return false;
            if (signals.audio) a.inst.node.connect(b.inst.input);
        }
        this.cables.push(cable);
        a.def.connected?.(a, b, a.inst.getTargets?.() ?? []); // e.g. MULTICTL copies routes to a module of a routed type
        this.syncAllThrough();
        this.emit();
        return true;
    }

    disconnect(cable, notify = true) {
        const i = this.cables.indexOf(cable);
        if (i < 0) return;
        this.cables.splice(i, 1);
        const a = this.modules.get(cable.from);
        const b = this.modules.get(cable.to);
        if (this.audioLinks.delete(cable)) a.inst.node.disconnect(b.inst.input);
        else if (a.def.modulator) {
            a.def.disconnected?.(a, b); // e.g. MULTICTL forgets its routes to that module
            this.updateRoutes(a); // gives the controller back its own value
        }
        else {
            const signals = this.signals(a, b);
            if (signals.midi || a.inst.outSignals) a.inst.releaseTarget?.(this.midiTargets.get(cable) ?? b.inst);
            if (signals.audio) a.inst.node.disconnect(b.inst.input);
        }
        this.midiTargets.delete(cable);
        this.syncAllThrough();
        if (notify) this.emit();
    }

    destroy() {
        this.dead = true;
        this.listeners.clear();
        this.watchers.clear();
        this.modules.forEach((e) => { e.inst.destroy(); e.dead = true; });
        this.modules.clear();
        this.cables = [];
        this.midiTargets.clear();
    }

    // ---- persistence (nested Patch modules are embedded recursively) ----
    toJSON() {
        return {
            ...(this.tempoStep === 0.01 ? { tempoStep: 0.01 } : {}),
            modules: [...this.modules.values()].map((e) => ({
                id: e.id, type: e.def.type, x: e.x, y: e.y, values: { ...e.values },
                color: e.color ?? null,
                ...(e.name ? { name: e.name } : {}),
                ...(e.state ? { state: cloneState(e.inst.serializeState?.() ?? e.state) } : {}),
                ...(e.inst.patch ? { patch: e.inst.patch.toJSON() } : {}),
            })),
            cables: this.cables.map((c) => ({ ...c })),
            ...(this.midiLock !== null ? { midiLock: this.midiLock } : {}),
            ...(this.songJSON() ? { song: this.songJSON() } : {}),
        };
    }

    // toJSON() for the unsaved-changes check (main.js): controllers that move by themselves while
    // playing are left out, as they are no edits: those driven by a modulator or by an automation
    // clip of this level's song (`song`: the root's lives in the engine), and a Patch module's mapped
    // controller that follows such a controller inside. Returns { json, moving: Set of 'id pid' }.
    editsJSON(song = this._song) {
        const json = this.toJSON();
        const moving = new Set();
        for (const c of song?.clips ?? []) {
            if (c.kind !== 'auto') continue;
            const t = this.modules.get(c.target);
            const p = t && controllerAt(paramsOf(t), c.controller | 0);
            if (p) moving.add(`${t.id} ${p.id}`);
        }
        for (const m of json.modules) {
            const e = this.modules.get(m.id);
            if (m.patch && e?.inst.patch) {
                const inner = e.inst.patch.editsJSON();
                m.patch = inner.json;
                for (const map of e.state?.maps ?? []) {
                    const p = mappedController(e.inst.patch, map)?.p;
                    if (p && inner.moving.has(`${map.module} ${p.id}`)) moving.add(`${m.id} ${map.key}`);
                }
            }
            for (const pid of Object.keys(m.values)) {
                if (moving.has(`${m.id} ${pid}`) || this.isDriven(m.id, pid, true)) {
                    moving.add(`${m.id} ${pid}`);
                    delete m.values[pid];
                }
            }
        }
        return { json, moving };
    }

    async load(data) {
        this.validateInstanceTree(data);
        // Files without the precision marker retain their original tempo-curve quantisation.
        this.tempoStep = data.tempoStep === 0.01 ? 0.01 : 1;
        [...this.modules.keys()].forEach((id) => this.removeModule(id));
        this.midiLock = Number.isInteger(data.midiLock) ? data.midiLock : null;
        this.song = data.song ?? null;
        for (const m of data.modules) {
            if (m.id === 0) {
                const out = this.modules.get(0);
                out.x = m.x; out.y = m.y;
                if (cleanName(m.name)) out.name = cleanName(m.name); else delete out.name;
                out.color = cleanColor(m.color);
                if (out.def.defaultState) out.state = m.state ? out.def.normalizeState?.(m.state) ?? cloneState(m.state) : out.def.defaultState();
                for (const [k, v] of Object.entries(m.values ?? {})) this.setParam(0, k, v);
                continue;
            }
            const e = await this.addModule(m.type, m);
            if (m.patch && e.inst.patch) await e.inst.patch.load(m.patch);
        }
        for (const c of data.cables ?? []) this.connect(c.from, c.to);
        for (const e of this.modules.values()) e.inst.resolveMaps?.();
    }
}

// Runtimes of one patch level: `ids` = Patch module numbers from `root` down. The edited one first,
// then the hidden copies of every instance (Instances > 1) at each level on the way.
export function runtimesAt(root, ids = []) {
    let rts = [root];
    for (const id of ids) {
        rts = rts.flatMap((r) => {
            const m = r.modules.get(id);
            return m?.inst.patch ? [m.inst.patch, ...(m.inst.clones ?? [])] : [];
        });
    }
    return rts;
}

// TimeLines of the level at `path` (Patch module numbers from root; [] = the main patch, whose song
// is mainSong) and, with `nested`, every Patch's own song inside it too, as { key, path, rt, song,
// getTarget, setAuto }. Playback uses only the level's own (nested: false): a Patch's TimeLine is a
// sketch pad heard only from inside that Patch. Notes of a layer play its modules in the edited
// instance; automation drives the controller in every instance, so they stay alike.
export function songLayers(root, mainSong, path = [], { nested = true } = {}) {
    const layers = [];
    const walk = (rts, path, song) => {
        const [rt] = rts;
        layers.push({
            key: path.join('/'),
            path,
            rt,
            song,
            getTarget: (id) => {
                const e = id === null || id === undefined ? null : rt.modules.get(id);
                return e?.def.acceptsMidi ? e.inst : null;
            },
            setAuto: (id, clip, value) => {
                for (const r of rts) r.automate(id, clip?.target ?? null, clip?.controller ?? 0, value);
            },
        });
        if (nested) for (const e of rt.modules.values()) {
            if (e.inst.patch) walk(rts.flatMap((r) => runtimesAt(r, [e.id])), [...path, e.id], e.inst.patch.song);
        }
    };
    const rts = runtimesAt(root, path);
    if (rts.length) walk(rts, path, path.length ? rts[0].song : mainSong);
    return layers;
}
