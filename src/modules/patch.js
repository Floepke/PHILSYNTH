// A Patch is a folder: it holds a whole project (with its own Output, module 0).
// Incoming audio is routed to the inner module selected by 'Input Module'.
// The inner Output module feeds this module's output.
//
// Instances (1..16): when > 1 and Input Module is a MIDI-only module or an OPERATOR,
// the contents run that many times and incoming notes go round robin over the
// instances (a free instance first). Instance 1 is the one you edit; the others are hidden
// copies kept in sync with it. Every instance runs its own random generators (drift, Random
// LFO, ...) and seeded modules (REVERB) get a per-instance salt, so no two instances are alike.
// SPECTRA copies share their rendered PCM and phase-frame generator, but keep independent voices.
// Only one Patch along each nesting path may have Instances > 1.
// The copies (instance 2..16) may render on worker threads (src/dsp/instancepool.js): each copy
// is a partition of its own (PatchRuntime.part, src/patch.js).
//
// Mapped controllers (state.maps, edited in the Controllers dialog): any controller of any module
// inside can be mapped to an extra controller of this module (numbered from 11, reserving room
// for native controllers). It shows and sets that inner controller's value (saved inside, every instance
// follows), and LFOs / automation clips on it drive the inner controller for real (on the audio
// thread, every instance). A nested Patch's own mapped controllers can be mapped again one level up.
//
// Passing out (see passesMod in src/patch.js): notes cabled into the inner Output (MULTIMIDI,
// STRUM) go out over this module's cables to MIDI modules, and modulators cabled into the inner
// Output (LFO, ADSR, ENVELOPE, ...) drive controller Out Controller of the modules this module is
// cabled to. A Patch can so be a custom MIDI or modulation module built from stock modules.
import { paramsOf, controllerAt, controllerNumber } from '../params.js';
import { NoteLife } from '../notelife.js';
import { validControllerGroup } from '../controllercolors.js';

const MAX_INSTANCES = 16;
const MAP_KEY = /^map\d+$/;
export const FIRST_MAPPED_CONTROLLER = 11;
export const INSTANCE_LIMIT_MESSAGE = 'Only one multiple-instance PATCH is allowed along each nesting path.\n\nEach instance copies the entire patch, including all nested modules. Nesting 16 instances inside 16 instances creates 256 copies of the inner patch. This multiplies memory use and can greatly increase DSP processing, slowing the app or causing audio dropouts.\n\nKeep Instances at 1 on either the containing PATCH or the nested PATCH. Single-instance folders can nest freely.';

// state: { maps: [{ key, module, param, label, controllerGroup? }], controllerGroups?: { inputModule?, instances? } }
// `param` is a stable ID in memory and a displayed controller number when saved, if resolvable.
export function normalizeMaps(state) {
    const seen = new Set();
    const maps = [];
    for (const m of Array.isArray(state?.maps) ? state.maps : []) {
        const key = String(m?.key ?? '');
        const module = Number(m?.module);
        const param = m?.param;
        const validParam = (typeof param === 'string' && param.length > 0) || (Number.isSafeInteger(param) && param >= 0);
        if (!MAP_KEY.test(key) || seen.has(key) || !Number.isInteger(module) || module < 0 || !validParam) continue;
        if (maps.some((x) => x.module === module && x.param === param)) continue;
        seen.add(key);
        maps.push({
            key, module, param, label: typeof m.label === 'string' ? m.label.slice(0, 40) : '',
            ...(validControllerGroup(m.controllerGroup) ? { controllerGroup: m.controllerGroup } : {}),
        });
    }
    const controllerGroups = {};
    for (const id of ['inputModule', 'instances']) {
        if (validControllerGroup(state?.controllerGroups?.[id])) controllerGroups[id] = state.controllerGroups[id];
    }
    return Object.keys(controllerGroups).length ? { maps, controllerGroups } : { maps };
}

// Runtime references use stable IDs; files may contain displayed controller numbers.
export function mappedController(patch, map) {
    const t = patch.modules.get(map.module);
    if (!t) return null;
    const params = paramsOf(t);
    const p = typeof map.param === 'number' ? controllerAt(params, map.param) : params.find((q) => q.id === map.param);
    return p ? { t, p } : null;
}

// unused key for a new mapping (keys stay put when others are removed or reordered)
export function nextMapKey(maps) {
    let n = 1;
    for (const m of maps) n = Math.max(n, +m.key.slice(3) + 1);
    return `map${n}`;
}

// structure of a saved patch (modules, types, cables, nested structure) without values/positions
const structure = (data) => JSON.stringify(data.modules.map((m) => [m.id, m.type, m.patch ? structure(m.patch) : 0])) + JSON.stringify(data.cables);

// copy all controller values (and module state) of `data` into runtime `rt` (same structure), nested patches too
function applyValues(rt, data) {
    for (const m of data.modules) {
        const e = rt.modules.get(m.id);
        if (!e) continue;
        for (const [k, v] of Object.entries(m.values)) if (e.values[k] !== v) rt.setParam(m.id, k, v);
        if (m.state && JSON.stringify(m.state) !== JSON.stringify(e.inst.serializeState?.() ?? e.state)) rt.setState(m.id, m.state);
        if (m.patch && e.inst.patch) applyValues(e.inst.patch, m.patch);
    }
    for (const e of rt.modules.values()) e.inst.resolveMaps?.();
}

export default {
    type: 'PATCH',
    color: '#ff0000',
    label: 'Patch (folder)',
    acceptsMidi: true, // forwarded to every MIDI-capable module inside
    hasInput: true,
    hasOutput: true,
    params: [
        // default 1: the first module inserted inside (always id 1) gets the input right away
        { id: 'inputModule', controllerGroup: 2, label: 'Input Module', min: 0, max: 1, default: 1, step: 1 },
        { id: 'instances', controllerGroup: 0, label: 'Instances', min: 1, max: MAX_INSTANCES, default: 1, step: 1 },
    ],
    defaultState: () => ({ maps: [] }),
    normalizeState: normalizeMaps,
    view: (entry, api) => api.patchControllers?.(entry) ?? null, // "Controllers…" button (main.js)
    async create(_ctx, def, host) {
        // signal buses: in -> the Input Module inside; the inner Output (of every instance) -> out
        const inGain = host.dsp.create('bus');
        const outGain = host.dsp.create('bus');
        const patch = await host.createPatch(outGain);
        let inst = null; // this module (its getMidiTargets is set by the parent patch)
        // ---- what the inner Output passes out (rt.outer of every instance's runtime) ----
        const outNotes = new Map(); // note id -> target modules it was sent to (its mod / off follow it)
        const outer = {
            // modules our control cables reach (an Output there passes on up)
            targets: () => (owner && entry
                ? owner.cables.filter((c) => c.from === entry.id).map((c) => owner.modules.get(c.to))
                    .filter((t) => t && owner.signals(entry, t).mod).flatMap((t) => owner.controlTargets(t))
                : []),
            noteOn(id, ...args) {
                const old = outNotes.get(id);
                if (old) {
                    if (!old.off) old.targets.forEach((t) => t.noteOff(id));
                    old.life.finish();
                }
                const ts = inst?.getMidiTargets?.() ?? [];
                const n = { targets: ts, off: false, life: new NoteLife(() => {
                    if (outNotes.get(id) === n) outNotes.delete(id);
                }) };
                outNotes.set(id, n);
                ts.forEach((t) => t.noteOn(id, ...args));
                n.life.start(ts, id);
            },
            noteMod(id, ...args) {
                const n = outNotes.get(id);
                n?.targets.forEach((t) => { if (n.life.targets.has(t)) t.noteMod(id, ...args); });
            },
            onNoteEnd(id, fn) {
                const n = outNotes.get(id);
                if (n) return n.life.onNoteEnd(fn);
                fn();
                return () => {};
            },
            noteOff(id) {
                const n = outNotes.get(id);
                if (!n || n.off) return;
                n.off = true;
                n.targets.forEach((t) => { if (n.life.targets.has(t)) t.noteOff(id); });
                n.life.release();
            },
            allOff() {
                for (const [id, n] of [...outNotes]) {
                    if (!n.off) n.targets.forEach((t) => t.noteOff(id));
                    n.life.finish();
                }
                outNotes.clear();
            },
        };
        patch.outer = outer;
        let target = 0;
        let instances = 1;
        let maps = []; // state.maps
        let controllerGroups = {};
        let entry = null; // this module in its parent patch (attach)
        let owner = null; // the parent patch runtime

        const route = () => {
            inGain.disconnect();
            for (const rt of runtimes()) {
                const t = rt.modules.get(target);
                if (t?.inst.input && (!t.def.audioThrough || t.values.mode > 0)) inGain.connect(t.inst.input);
            }
        };
        patch.listeners.add(route);

        // OSC and OPERATOR inputs modulate their MIDI-triggered voices.
        const midiTarget = () => {
            const t = patch.modules.get(target);
            return !!t && t.def.acceptsMidi && (!t.def.hasInput || t.def.audioThrough || t.def.type === 'OPERATOR' || t.def.type === 'OSC');
        };
        const wanted = () => (midiTarget()
            ? Math.min(instances, host.dsp.maxInstances?.(outGain.h, host.salt) ?? MAX_INSTANCES)
            : 1);

        // ---- hidden copies (instances 2..N), rebuilt on structure changes, values mirrored ----
        const clones = []; // { rt, sig }
        let destroyed = false;
        let pending = false;
        let syncing = null;
        const runtimes = () => [patch, ...clones.map((c) => c.rt)];
        const hasMultiple = (rt) => [...rt.modules.values()].some((e) => e.inst.patch
            && (e.values.instances > 1 || hasMultiple(e.inst.patch)));
        const instanceRestriction = () => owner?.hasMultipleInstances
            ? 'Instances are managed by a parent PATCH'
            : hasMultiple(patch) ? 'A nested PATCH already uses multiple instances' : '';
        route();

        async function syncNow() {
            let rebuilt = false;
            while (pending && !destroyed) {
                pending = false;
                const n = wanted();
                while (clones.length > n - 1) { clones.pop().rt.destroy(); rebuilt = true; }
                const data = patch.toJSON();
                const sig = structure(data);
                for (let k = 0; k < n - 1 && !destroyed; k++) {
                    const c = clones[k];
                    if (c && c.sig === sig) { applyValues(c.rt, data); continue; }
                    const rt = await host.createPatch(outGain, k + 1);
                    rt.parentEntry = entry;
                    rt.outer = outer;
                    await rt.load(data);
                    if (destroyed || pending) { rt.destroy(); break; } // changed meanwhile: start over
                    c?.rt.destroy();
                    clones[k] = { rt, sig };
                    rebuilt = true;
                }
            }
            syncing = null;
            if (rebuilt && !destroyed) route();
            if (rebuilt && !destroyed) owner?.engine.syncPlayback?.();
            // modulation of mapped controllers is routed to every instance: new copies need new routes
            if (rebuilt && !destroyed && maps.length) owner?.changed();
        }
        const sync = () => {
            pending = true;
            if (host.dsp.deferSync?.()) return Promise.resolve();
            if (!syncing) {
                syncing = Promise.resolve().then(syncNow).catch((error) => {
                    syncing = null;
                    if (owner?.engine.onError) owner.engine.onError(error);
                    else console.error('Patch instance synchronization failed:', error);
                    throw error;
                });
                syncing.catch(() => {}); // watchers do not await; explicit sync callers receive the rejection
            }
            return syncing;
        };
        patch.watchers.add(sync);

        // MIDI goes only to the Input Module (of one instance); other modules inside get notes only
        // through inner MIDI cables. Input Module 0 passes the notes straight on to the inner Output.
        const notes = new Map(); // note id -> { rt, insts, off }
        const midiOf = (rt) => {
            const t = rt.modules.get(target);
            return t && (target === 0 || t.def.acceptsMidi) ? [t.inst] : [];
        };
        let next = 0;
        const pickRuntime = () => {
            const all = runtimes().slice(0, wanted());
            if (all.length === 1) return all[0];
            const busy = new Set();
            const held = new Set(); // instances playing a held live note: taken only when all are
            for (const n of notes.values()) if (!n.off) { busy.add(n.rt); if (n.live) held.add(n.rt); }
            const first = (skip) => {
                for (let i = 0; i < all.length; i++) {
                    const j = (next + i) % all.length;
                    if (!skip.has(all[j])) return j;
                }
                return -1;
            };
            let k = first(busy);
            if (k < 0) k = first(held);
            if (k < 0) k = next % all.length;
            next = k + 1;
            return all[k];
        };
        // targetsOf(rt): the modules of instance rt that get the note
        const playIn = (targetsOf, id, pitch, vel, phase, time, live = false) => {
            const old = notes.get(id);
            if (old) {
                if (!old.off && !old.rt.dead) old.insts.forEach((i) => i.noteOff(id));
                old.life.finish();
            }
            const rt = pickRuntime();
            const insts = targetsOf(rt);
            const n = { rt, insts, off: 0, live, life: new NoteLife(() => {
                if (notes.get(id) === n) notes.delete(id);
            }) };
            notes.set(id, n);
            insts.forEach((i) => i.noteOn(id, pitch, vel, phase, time));
            n.life.start(insts, id);
        };

        const apply = (id, v) => {
            inst.validateParam(id, v);
            if (id === 'inputModule') { target = v | 0; route(); sync(); }
            else if (id === 'instances') { instances = Math.max(1, Math.min(MAX_INSTANCES, v | 0)); sync(); }
        };

        // ---- mapped controllers ----
        const mapOf = (key) => maps.find((m) => m.key === key);
        const innerParam = (m) => mappedController(patch, m);
        // entry.values[key] always shows the inner controller's (saved) value
        const mirror = () => {
            if (!entry) return;
            for (const k of Object.keys(entry.values)) if (MAP_KEY.test(k) && !mapOf(k)) delete entry.values[k];
            for (const m of maps) {
                const r = innerParam(m);
                if (r && r.p.id in r.t.values) entry.values[m.key] = r.t.values[r.p.id];
                else delete entry.values[m.key];
            }
        };
        const mappedParam = (m) => {
            const r = innerParam(m);
            if (!r) return null; // its module (or controller) is gone: listed as missing in the dialog
            const { t, p } = r;
            return {
                id: m.key,
                label: m.label || p.label,
                controllerGroup: m.controllerGroup ?? 0,
                min: p.min,
                get max() { return p.max; },
                get disabled() { return p.disabled; },
                get disabledReason() { return p.disabledReason; },
                default: p.default ?? p.min,
                ...(p.step !== undefined ? { step: p.step } : {}),
                get drivenStep() { return p.drivenStep; },
                ...(p.wheelStep ? { wheelStep: p.wheelStep } : {}),
                ...(p.wheelSingleStep ? { wheelSingleStep: p.wheelSingleStep } : {}),
                ...(p.scale ? { scale: p.scale } : {}),
                ...(p.options ? { options: p.options } : {}),
                ...(p.snapValues ? { snapValues: () => p.snapValues(t.values) } : {}),
                format: (v) => (p.format ? p.format(v, t.values) : p.options ? p.options[v] : String(+(+v).toFixed(3))),
                map: m,
                routes: () => runtimes().flatMap((rt) => rt.routesTo(m.module, p.id)),
            };
        };
        // a modulator in our parent patch drives a mapped controller (it is applied on the inner kernels)
        patch.drivenFromOutside = (tid, pid) => maps.some((m) => m.module === tid && innerParam(m)?.p.id === pid && owner?.isDriven(entry.id, m.key, true));
        // a driven inner controller moved: ours follows (and so on up), without an undo step
        patch.forward = (tid, pid, v) => {
            for (const m of maps) {
                if (m.module !== tid || innerParam(m)?.p.id !== pid || !entry || entry.values[m.key] === v) continue;
                entry.values[m.key] = v;
                owner?.engine.onDrive?.(entry, m.key, v);
                owner?.forward?.(entry.id, m.key, v);
            }
        };

        inst = {
            node: outGain,
            input: inGain,
            patch,
            // what our cables carry besides audio: notes / modulation cabled into the inner Output
            // (audio: some module inside cables sound into the Output; only used for the cable's look)
            outSignals: () => {
                const o = patch.modules.get(0);
                return {
                    audio: patch.cables.some((c) => c.to === 0 && patch.signals(patch.modules.get(c.from), o).audio),
                    midi: patch.hasMidiInput(0),
                    mod: patch.passOutControllers().size > 0,
                };
            },
            // a MIDI cable of ours was removed: end the notes we sent over it
            releaseTarget(t) {
                for (const [id, n] of outNotes) {
                    const i = n.targets.indexOf(t);
                    if (i < 0) continue;
                    n.targets.splice(i, 1);
                    if (!n.off) t.noteOff(id);
                    n.life.remove(t);
                }
            },
            get clones() { return clones.map((c) => c.rt); },
            sync,
            validateParam(id, v) {
                const m = mapOf(id);
                if (m) {
                    const r = innerParam(m);
                    r?.t.inst.validateParam?.(r.p.id, v);
                } else if (id === 'instances' && v > 1) {
                    const reason = instanceRestriction();
                    if (reason) throw new Error(`PATCH Instances: ${reason}.\n\n${INSTANCE_LIMIT_MESSAGE}`);
                }
            },
            // slider range follows the highest module id inside; mapped controllers follow
            params: () => [
                { ...def.params[0], controllerGroup: controllerGroups.inputModule ?? def.params[0].controllerGroup, max: Math.max(1, ...patch.modules.keys()) },
                {
                    ...def.params[1],
                    controllerGroup: controllerGroups.instances ?? def.params[1].controllerGroup,
                    get max() { return instanceRestriction() ? 1 : MAX_INSTANCES; },
                    get disabled() { return !!instanceRestriction(); },
                    get disabledReason() { return instanceRestriction(); },
                    format: (v) => instanceRestriction() ? `1 · ${instanceRestriction()}` : (v <= 1 ? '1' : midiTarget() ? `${v} · round robin` : `${v} · off (Input Module is not a MIDI module)`),
                },
                ...maps.map(mappedParam).filter(Boolean).map((p, i) => Object.assign(p, { number: FIRST_MAPPED_CONTROLLER + i })),
            ],
            ctl: outGain, // receives modulation of Input Module / Instances (applied by onModulated)
            attach(e, rt) {
                entry = e;
                owner = rt;
                patch.parentEntry = e;
                mirror();
            },
            mirror,
            setState(st) {
                const normalized = normalizeMaps(st);
                maps = normalized.maps;
                controllerGroups = normalized.controllerGroups ?? {};
                mirror();
            },
            resolveMaps() {
                if (!entry || !maps.some((m) => typeof m.param === 'number')) return;
                const resolved = maps.map((m) => {
                    if (typeof m.param !== 'number') return m;
                    const r = innerParam(m);
                    return r ? { ...m, param: r.p.id } : m;
                });
                entry.state = normalizeMaps({ ...entry.state, maps: resolved });
                inst.setState(entry.state);
            },
            serializeState() {
                return {
                    ...entry.state,
                    maps: maps.map((m) => {
                        const r = innerParam(m);
                        if (!r) return m;
                        const params = paramsOf(r.t);
                        const index = params.findIndex((p) => p.id === r.p.id);
                        return index < 0 ? m : { ...m, param: controllerNumber(params[index], index) };
                    }),
                };
            },
            setParam(id, v) {
                const m = mapOf(id);
                if (m) {
                    const r = innerParam(m);
                    if (r && r.t.values[r.p.id] !== v) patch.setParam(m.module, r.p.id, v);
                    return;
                }
                if (MAP_KEY.test(id)) return; // a mapping that was just removed
                apply(id, v);
                outGain.param(id, v);
            },
            // automation of a mapped controller: drive the inner one (every instance), no undo step
            driveParam(id, v) {
                const m = mapOf(id);
                if (!m) return MAP_KEY.test(id);
                runtimes().forEach((rt) => {
                    const r = mappedController(rt, m);
                    if (r) rt.driveId(m.module, r.p.id, v);
                });
                return true;
            },
            onModulated: (id, v) => apply(id, v),
            // a note's mod/off go to the modules that got its noteOn, even if cables changed since
            // (released notes stay known for a while, so drift still reaches their release tail)
            noteOn(id, pitch, vel, phase, time) {
                playIn(midiOf, id, pitch, vel, phase, time);
            },
            // Live notes (keyboard, MIDI device) played on a module inside (ids: its module numbers
            // below this Patch; none: this Patch itself) join the round robin like clip notes: each goes to that module in a
            // free instance, and clip notes skip the instances held by live notes (and vice versa).
            // null with a single instance: the module is played directly.
            liveTarget(ids) {
                if (wanted() <= 1) return null;
                const live = new Set();
                const at = (rt) => {
                    if (!ids.length) return midiOf(rt); // played on this Patch itself
                    for (const k of ids.slice(0, -1)) rt = rt?.modules.get(k)?.inst.patch;
                    const e = rt?.modules.get(ids.at(-1));
                    return e?.def.acceptsMidi ? [e.inst] : [];
                };
                return {
                    noteOn(id, pitch, vel, phase, time) { live.add(id); playIn(at, id, pitch, vel, phase, time, true); },
                    noteMod: (id, pitch, vel) => inst.noteMod(id, pitch, vel),
                    onNoteEnd: (id, fn) => inst.onNoteEnd(id, fn),
                    noteOff(id) { live.delete(id); inst.noteOff(id); },
                    allOff() { [...live].forEach((id) => this.noteOff(id)); },
                };
            },
            noteMod(id, pitch, vel) {
                const n = notes.get(id);
                if (n && !n.rt.dead) n.insts.forEach((i) => i.noteMod(id, pitch, vel));
            },
            onNoteEnd(id, fn) {
                const n = notes.get(id);
                if (n) return n.life.onNoteEnd(fn);
                fn();
                return () => {};
            },
            noteOff(id) {
                const n = notes.get(id);
                if (!n || n.off) return;
                n.off = Date.now();
                if (!n.rt.dead) n.insts.forEach((i) => i.noteOff(id));
                n.life.release();
            },
            allOff() {
                for (const n of [...notes.values()]) n.life.finish();
                notes.clear();
                runtimes().forEach((rt) => {
                    midiOf(rt).forEach((i) => i.allOff());
                    for (const e of rt.modules.values()) if (e.def.midiOut && !e.def.acceptsMidi) e.inst.allOff();
                });
            },
            destroy() {
                destroyed = true;
                for (const n of [...notes.values()]) n.life.finish();
                outer.allOff();
                clones.splice(0).forEach((c) => c.rt.destroy());
                patch.destroy();
                inGain.destroy();
                outGain.destroy();
            },
        };
        return inst;
    },
};
