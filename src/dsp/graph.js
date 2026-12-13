// The whole DSP of a project, run on the audio thread by src/engine.worklet.js (one AudioWorklet
// for everything instead of one AudioWorkletNode per module). Pure JS, so tests run it directly.
//
// Nodes are kernels (src/dsp/kernel.js) addressed by a handle; node 0 is the master bus (the
// worklet's output). Every module of every patch level (nested Patch modules and their instances
// included) is a node here: the main thread (src/dsp/host.js) mirrors its structure as a flat
// graph of audio edges.
//
// Per render quantum:
//   1. modulators (LFO, ADSR, VELOCITY2CTL) step and their value is mapped onto the controllers
//      their routes point to (Out Min/Out Max/Amplitude), directly on the target kernels;
//   2. the nodes that reach the master bus are rendered in dependency order. A single live input
//      is passed through without copying, several are summed; silent sources are skipped and
//      passive nodes (buses, gains) with only silent inputs are not rendered at all.
//      Carrier-aware kernels receive their chosen source separately from the sum of the rest.
//   SOUND2CTL and its audio sources also render when routed; its sampled voltage is applied
//   after step 2 for the next quantum (control feedback is therefore one block delayed).
//   Sound loops (a cable may close one through two or more FEEDBACK modules, see src/patch.js)
//   render sample by sample: the nodes of a loop (a strongly connected part of the order) form a
//   group rendered at the place of its last member, each member one sample at a time in order. A
//   source that is a later member (or the node itself) gives its previous sample, so a loop adds
//   exactly one sample of delay. Per sample the rules above apply (silent sources skipped,
//   passive nodes without a live source skipped); a silent sample is written as 0 and liveAt[]
//   remembers which samples were live.
//   Tuned loops: a DELAY in Note unit inside a loop gets controller `loop` every quantum (before
//   step 2): the samples the rest of its loop delays the tone, so it rings at the note's pitch.
//   That is one sample per back step of the loop's shortest cycle through the DELAY, plus the
//   phase delay of every FILTER on that cycle at the frequency of the DELAY's newest note
//   (src/dsp/loopphase.js, from the FILTER's controller values; DELAY Loop Tuning Off leaves the
//   FILTERs out). Outside a loop `loop` is 1.
// Changed modulated values are collected and sent to the main thread by report() (for display).
//
// Messages (arrays, batched by the host): ['add', h, kind, opts] ['del', h] ['con', from, to]
// ['dis', from, to] ['msg', h, message] ['routes', h, [{ to, id, min, max, scale, step }]]
// ['clock', on] (report the audio time even without modulation changes, for MULTIMIDI drift)
// ['scope', [h...]] (watch these nodes for the cable display, see scope()).
// ['record', h, settings | null] captures a node into a bounded shared buffer, or stops it.
// ['add', h, kind, opts, part]: a node of a PATCH instance copy; with a pool (setPool) it renders
// on a worker (src/dsp/instancepool.js) and is a remote node here. Step 2 then runs as steps:
// fetching what workers rendered right before it is needed, publishing what they need right
// after it is rendered, and rendering what doesn't depend on them first (see overlap / stepsOf).
//
// new Graph({ kernels, heap, native }): `kernels` overrides kinds of the JS registry (the C++
// kernels of src/dsp/wasm.js); with a `heap` every node's audio buffers live in that wasm memory,
// so C++ kernels work on them in place (views are remade when the memory grows). When all nodes
// in the render order are C++ kernels (and `native` isn't false), rebuild() uploads the order as
// a program and render() runs step 2 with one call (ms_run, cpp/engine.cpp); the nodes' silent
// flags then live in C++ (GNode records) and are read back when the topology changes.
import { KERNELS } from './kernels.js';
import { fromNorm, toNorm } from '../params.js';
import { filterPhaseDelay } from './loopphase.js';
import { noteHz } from '../modules/delaytime.js';
import { AudioAnalysis, ANALYSIS_SIZE } from './analysis.js';
import { RecordingBuffer } from '../audioeditor/recordingbuffer.js';

const BLOCK = 128;
const NO_INPUT = [[]];
// Cable scope: the waveform of every watched node, one point per SCOPE_DECIM samples (the mean of
// (L+R)/2 over them, so SCOPE_PTS points per quantum), sent with the reports. After SCOPE_QUIET
// silent points in a row nothing is sent until sound returns. Per watched node it also flags
// whether any raw sample went beyond ±1 since the last report (the cable shows it, cablescope.js).
export const SCOPE_DECIM = 4;
export const SCOPE_PTS = BLOCK / SCOPE_DECIM;
export const SCOPE_QUIET = 8192;
const SCOPE_MAX = SCOPE_PTS * 32; // points kept between two reports (older ones are dropped)

// controller `id` of a modulator node is one of its mapping controllers (kept in node.depth)
const isDepth = (node, id) => node.modulator && (id in node.depth || !!node.depthIds?.test(id));

export class Graph {
    constructor({ kernels = null, heap = null, native = true } = {}) {
        this.kernels = kernels ? { ...KERNELS, ...kernels } : KERNELS;
        this.heap = heap;
        this.x = native && heap ? heap.x : null; // wasm exports for the native graph runner
        this.native = false; // rendering with the native runner (see rebuild)
        this.steps = []; // render steps of step 2 (see steps())
        this.progs = []; // native programs of the steps (heap pointers)
        this.pool = null; // PATCH instance workers (src/dsp/instancepool.js), audio thread only
        this.block = 0;
        this.sinks = new Set(); // worker: exported nodes, rendered like the master bus
        this.recordings = new Map();
        const silence = new Float32Array(BLOCK);
        this.recordSilence = [silence, silence];
        this.nodes = new Map();
        this.order = []; // audio nodes reaching the master bus, sources first
        this.plan = []; // the order with sound loops as groups (see loops())
        this.mods = []; // modulator nodes
        this.tuned = []; // DELAY nodes in a sound loop (see tuneLoops)
        this.dirty = true;
        this.clock = false;
        this.pending = new Set(); // routes whose applied value changed since the last report
        this.noteWatches = new Map();
        this.noteSinks = new Set();
        this.ended = [];
        this.scopeH = []; // watched node handles
        this.scopeBuf = new Float32Array(0); // points since the last report: [point][node]
        this.scopeN = 0;
        this.scopeQuiet = SCOPE_QUIET + 1;
        this.scopeClip = new Uint8Array(0); // per watched node: a sample beyond ±1 since the last report
        this.meters = new Set(); // nodes whose kernel has a `meter` value (static meter = true)
        this.ext = null; // inputs of the engine worklet (microphones, see src/mics.js) for this quantum
        this.analysis = null;
        this.master = this.add(0, 'bus');
    }

    handle(batch) {
        for (const op of batch) this.op(op);
    }

    op([t, a, b, c, d]) {
        switch (t) {
            case 'add': this.add(a, b, c, d); break;
            case 'del': this.remove(a); break;
            case 'con': this.connect(a, b); break;
            case 'dis': this.disconnect(a, b); break;
            case 'msg': this.message(a, b); break;
            case 'routes': this.setRoutes(a, b); break;
            case 'clock': this.clock = !!a; break;
            case 'scope': this.setScope(a); break;
            case 'analyse': this.setAnalysis(a, b); break;
            case 'record': this.setRecording(a, b); break;
            case 'panic': this.panic(); break;
            case 'songStart': this.songStart(); break;
            case 'watchNote': this.watchNote(a, b, c); break;
        }
    }

    // the (first) native program, 0 when rendering in JS
    get prog() { return this.native ? (this.progs[0] ?? 0) : 0; }

    // set before any node is added (src/engine.worklet.js)
    setPool(pool) {
        this.pool = pool;
        pool.onNoteEnd = (h, id) => this.finishNote(h, id);
    }

    watchNote(h, id, active, fn = null) {
        let notes = this.noteWatches.get(h);
        let watch = notes?.get(id);
        if (active && !watch) {
            if (!notes) {
                this.noteWatches.set(h, notes = new Map());
                const node = this.nodes.get(h);
                if (node?.audio && !this.order.includes(node)) {
                    this.noteSinks.add(h);
                    this.dirty = true;
                }
            }
            notes.set(id, watch = { external: false, listeners: new Set() });
            this.nodes.get(h)?.link?.post(['watchNote', h, id, true]);
        }
        if (!watch) return;
        if (fn) {
            if (active) watch.listeners.add(fn);
            else watch.listeners.delete(fn);
        } else watch.external = active;
        if (!watch.external && !watch.listeners.size) {
            notes.delete(id);
            if (!notes.size) {
                this.noteWatches.delete(h);
                if (this.noteSinks.delete(h)) this.dirty = true;
            }
            this.nodes.get(h)?.link?.post(['watchNote', h, id, false]);
        }
    }

    onNoteEnd(h, id, fn) {
        this.watchNote(h, id, true, fn);
        return () => this.watchNote(h, id, false, fn);
    }

    finishNote(h, id) {
        const notes = this.noteWatches.get(h);
        const watch = notes?.get(id);
        if (!watch) return;
        notes.delete(id);
        if (!notes.size) {
            this.noteWatches.delete(h);
            if (this.noteSinks.delete(h)) this.dirty = true;
        }
        if (watch.external) this.ended.push(h, id);
        for (const fn of [...watch.listeners]) fn();
    }

    checkNotes() {
        for (const [h, notes] of this.noteWatches) {
            const node = this.nodes.get(h);
            if (node?.link && !node.link.dead) continue;
            for (const id of notes.keys()) if (!node?.k.hasNote?.(id)) this.finishNote(h, id);
        }
    }

    // part: the PATCH instance copy the node belongs to (0: none, see src/patch.js); with a pool,
    // its audio modules render on a worker and the node here is a remote stand-in for them
    add(h, kind, opts, part = 0) {
        const K = this.kernels[kind];
        if (!K) throw new Error(`Unknown DSP kernel: ${kind}`);
        const remote = this.pool && part > 0 && !K.modulator && !K.external && K.audio !== false && !K.audioThrough;
        const link = remote ? this.pool.take(part) : null;
        const node = {
            h, kind, k: link ? link.proxy(h) : new K(opts ?? {}),
            link, // remote: the worker it renders on
            part,
            stand: null, // { io, slot }: outs come from another thread (an export / a worker's import)
            taps: null, // [{ io, slot }]: outs go to other threads after rendering
            srcs: [], dsts: [],
            modulator: !!K.modulator,
            audio: K.audio !== false && (!K.modulator || !!K.audioInput),
            audioInput: !!K.audioInput,
            through: !!K.audioThrough, // LFO: audio node only while sound is cabled in (see rebuild)
            passive: !!K.passive,
            carrierInputs: K.carrierInput ? [[], []] : null,
            outs: null,
            outPtr: 0, // heap: [L, R] buffers of outs
            sums: null, // [[L, R]] scratch for summing several inputs (allocated on demand)
            sumPtr: 0,
            rec: 0, // native: the node's GNode record
            silent: true,
            loop: null, // the sound-loop group the node renders in (see loops()), or null
            rank: 0, // its place in that group
            loopSrcs: null, // per source { s, inner: in the group, back: gives its previous sample }
            liveAt: null, // in a loop: which samples of outs were live (Uint8Array(BLOCK))
            one: null, // in a loop: one-sample input / carrier / output buffers (see oneBuffers)
            onePtr: 0,
            routes: [], // modulators: [{ node, id, min, max, scale, step, lo, hi, last }]
            depth: { outMin: 0, outMax: 100, amp: 100, outSmooth: 0 }, // modulators: mapping controllers
            values: {}, // last controller values, also the starting point of a new smoothed route
            depthIds: K.depthIds ?? null, // more mapping controllers (MULTICTL route ranges: lo / hi of a route)
            tune: null, // DELAY in a sound loop: { filters, back, key } (see loops / tuneLoops)
            loopSent: 1, // DELAY: last `loop` controller value given to the kernel
            notePitch: 60, // DELAY: pitch of its newest note
            noteId: null,
        };
        if (this.heap) node.outPtr = this.heap.alloc(2 * BLOCK * 4);
        node.outs = this.stereo(node.outPtr);
        if (link) {
            link.nodes++;
            link.post(['add', h, kind, opts ?? null]);
            // a placeholder record: native programs read its outs and silent flag like any source
            if (this.x) node.rec = this.x.ms_node(0, node.outPtr, 0);
            this.nodes.set(h, node);
            this.dirty = true;
            return node;
        }
        if (K.external) node.k.graph = this; // reads this.ext (e.g. the INPUT kernel)
        if (K.meter) { node.meterSent = NaN; this.meters.add(node); }
        if (this.x && K.wasm) node.rec = this.x.ms_node(node.k.ptr, node.outPtr, (node.passive ? 1 : 0) | (node.carrierInputs ? 2 : 0));
        this.nodes.set(h, node);
        this.dirty = true;
        return node;
    }

    // worker: the stand-in of an audio-thread node cabled into this worker's nodes
    addStand(h, stand) {
        const n = this.add(h, 'bus');
        n.audio = false;
        n.stand = stand;
        return n;
    }

    // worker: rendered and sent after every quantum (taps), or no longer (null)
    setTaps(h, taps) {
        const n = this.nodes.get(h);
        if (!n) return;
        n.taps = taps;
        if (taps) this.sinks.add(n);
        else this.sinks.delete(n);
        this.dirty = true;
    }

    // [[L, R]] block buffers: views at ptr in the heap, or plain arrays without one
    stereo(ptr) {
        if (!this.heap) return [[new Float32Array(BLOCK), new Float32Array(BLOCK)]];
        return [[this.heap.f32(ptr, BLOCK), this.heap.f32(ptr + BLOCK * 4, BLOCK)]];
    }

    // one-sample buffers of a loop node: input L/R, carrier L/R, output L/R (6 floats at ptr)
    oneBuffers(ptr) {
        const [inL, inR, carL, carR, outL, outR] = [0, 1, 2, 3, 4, 5].map((k) => (this.heap ? this.heap.f32(ptr + k * 4, 1) : new Float32Array(1)));
        return { inL, inR, ins: [[inL, inR]], car: [carL, carR], outL, outR, outs: [[outL, outR]] };
    }

    // the wasm memory grew: views made before are detached
    remap() {
        for (const n of this.nodes.values()) {
            n.outs = this.stereo(n.outPtr);
            if (n.sums) n.sums = this.stereo(n.sumPtr);
            if (n.one) n.one = this.oneBuffers(n.onePtr);
        }
    }

    remove(h) {
        const node = this.nodes.get(h);
        if (!node || node === this.master) return;
        node.k.destroy?.();
        if (node.link) { node.link.nodes--; node.link.post(['del', h]); this.pool.drop(node.part); }
        this.meters.delete(node);
        this.sinks.delete(node);
        this.setRecording(h, null);
        if (node.rec) this.x.ms_node_free(node.rec);
        if (this.heap) {
            this.heap.free(node.outPtr);
            this.heap.free(node.sumPtr);
            this.heap.free(node.onePtr);
        }
        for (const s of [...node.srcs]) this.disconnect(s.h, h);
        for (const d of [...node.dsts]) this.disconnect(h, d.h);
        for (const m of this.nodes.values()) {
            if (!m.routes.length) continue;
            for (const r of m.routes) if (r.node === node || m === node) this.pending.delete(r);
            m.routes = m.routes.filter((r) => r.node !== node);
        }
        this.nodes.delete(h);
        for (const id of this.noteWatches.get(h)?.keys() ?? []) this.finishNote(h, id);
        this.dirty = true;
    }

    connect(from, to) {
        const a = this.nodes.get(from);
        const b = this.nodes.get(to);
        if (!a || !b || b.srcs.includes(a)) return;
        b.srcs.push(a);
        a.dsts.push(b);
        // within a worker; cables crossing the border are imports / exports (rebuild)
        if (a.link && a.link === b.link) a.link.post(['con', from, to]);
        this.dirty = true;
    }

    disconnect(from, to) {
        const a = this.nodes.get(from);
        const b = this.nodes.get(to);
        if (!a || !b) return;
        if (!b.srcs.includes(a)) return;
        b.srcs = b.srcs.filter((n) => n !== a);
        a.dsts = a.dsts.filter((n) => n !== b);
        if (a.link && a.link === b.link) a.link.post(['dis', from, to]);
        this.dirty = true;
    }

    message(h, m) {
        const node = this.nodes.get(h);
        if (!node) return;
        node.k.message(m);
        if (node.kind === 'delay') {
            if (m.type === 'noteOn') { node.noteId = m.id; node.notePitch = +m.pitch || 0; }
            else if (m.type === 'noteMod') for (const [id, pitch] of m.notes) if (id === node.noteId) node.notePitch = +pitch || 0;
        }
        if (m.type !== 'param') return;
        if (node.through && m.id === 'mode') this.dirty = true;
        node.values[m.id] = m.value;
        if (isDepth(node, m.id)) node.depth[m.id] = m.value;
        // a controller set by hand while modulated: re-apply the modulation on the next block
        for (const mod of this.mods) for (const r of mod.routes) if (r.node === node && r.id === m.id) r.last = NaN;
    }

    // MIDI/audio panic: every kernel drops its sounding state and the last block outputs are cleared
    // (a feedback cable would otherwise feed them back in)
    panic() {
        this.stopRecordings();
        for (const n of this.nodes.values()) {
            n.k.panic?.();
            for (const bufs of [n.outs, n.sums]) if (bufs) for (const [l, r] of bufs) { l.fill(0); r.fill(0); }
            n.silent = true;
            n.liveAt?.fill(0);
            if (n.rec) this.x.ms_node_set_silent(n.rec, 1);
        }
        this.pool?.broadcast(['panic']);
    }

    setRecording(h, settings) {
        const current = this.recordings.get(h);
        if (!settings) {
            if (current) {
                current.buffer.stop();
                this.recordings.delete(h);
                this.dirty = true;
            }
            return;
        }
        const node = this.nodes.get(h);
        if (!node?.audio || node.link) throw new Error(`Cannot record audio from node ${h}`);
        if (current) throw new Error(`Node ${h} is already recording`);
        const buffer = new RecordingBuffer(settings);
        if (buffer.capacity <= BLOCK) throw new Error('Recording buffer is too small');
        this.recordings.set(h, { node, buffer, mono: [null], stereo: [null, null], window: null });
        this.dirty = true;
    }

    setRecordingWindow(h, start, end, stop = false) {
        const capture = this.recordings.get(h);
        if (!capture) return;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > BLOCK) {
            throw new Error('Invalid recording window');
        }
        capture.window = { start, end, stop };
    }

    stopRecordings() {
        for (const { buffer } of this.recordings.values()) buffer.stop();
        if (this.recordings.size) this.dirty = true;
        this.recordings.clear();
    }

    // play from start: kernels that follow the song clock restart (LFO phase), so every playback
    // from the start sounds the same
    songStart() {
        for (const n of this.nodes.values()) n.k.songStart?.();
        this.pool?.broadcast(['songStart']);
    }

    setRoutes(h, list) {
        const node = this.nodes.get(h);
        if (!node) return;
        for (const r of node.routes) this.pending.delete(r);
        node.routes = list
            .map((r) => ({ node: this.nodes.get(r.to), id: r.id, min: r.min, max: r.max, scale: r.scale, step: r.step, lo: r.lo ?? null, hi: r.hi ?? null, last: NaN, smoothed: NaN }))
            .filter((r) => r.node);
        if (node.audioInput) this.dirty = true;
    }

    setScope(list) {
        this.scopeH = [...list];
        this.scopeBuf = new Float32Array(list.length * SCOPE_MAX);
        this.scopeN = 0;
        this.scopeClip = new Uint8Array(list.length);
    }

    setAnalysis(h, size = ANALYSIS_SIZE) {
        if ((this.analysis?.h ?? null) === h && (h === null || this.analysis.size === size)) return;
        this.analysis = h === null ? null : new AudioAnalysis(h, size);
        this.dirty = true;
    }

    // dependency order of everything that reaches the master bus (depth-first, sources first)
    rebuild() {
        this.dirty = false;
        const x = this.x;
        if (this.native) for (const n of this.nodes.values()) if (n.rec) n.silent = !!x.ms_node_silent(n.rec);
        // Audio modes render in audio order; controller mode ignores incoming sound.
        for (const n of this.nodes.values()) if (n.through) {
            n.audio = n.audioInput = n.k.mode > 0 && n.srcs.length > 0;
            if (!n.audio) n.silent = true;
        }
        const order = [];
        const seen = new Set();
        const visit = (n) => {
            if (seen.has(n)) return;
            seen.add(n);
            for (const s of n.srcs) visit(s);
            if (n.audio && !n.link) order.push(n); // remote: rendered by a worker
        };
        // Monitoring an uncabled module must not route it to the speakers. Visit it first so
        // the native runner still ends with the master bus, whose silence flag it returns.
        const monitored = this.nodes.get(this.analysis?.h);
        if (monitored?.audio) visit(monitored);
        // Uncabled receiving voices still need to advance their release envelopes.
        for (const h of this.noteSinks) { const n = this.nodes.get(h); if (n) visit(n); }
        for (const n of this.sinks) visit(n);
        for (const { node } of this.recordings.values()) visit(node);
        visit(this.master);
        // Audio-driven controllers need their sources even if no audio cable reaches the Output.
        for (const n of this.nodes.values()) if (n.audioInput && n.routes.length) visit(n);
        this.order = order;
        if (this.pool) this.pool.sync(this.nodes.values());
        this.plan = this.overlap(this.loops(order));
        this.mods = [...this.nodes.values()].filter((n) => n.modulator);
        for (const n of this.nodes.values()) if (!seen.has(n) || (n.link && !n.stand)) n.silent = true;
        // summing buffers up front: render() must not allocate (a growing heap detaches the views)
        for (const n of order) {
            if (n.sums || n.srcs.length < 2) continue;
            if (this.heap) n.sumPtr = this.heap.alloc(2 * BLOCK * 4);
            n.sums = this.stereo(n.sumPtr);
            if (n.rec) x.ms_node_sum(n.rec, n.sumPtr);
        }
        for (const p of this.progs) this.heap.free(p);
        this.progs = [];
        this.native = !!x && order.every((n) => n.rec);
        this.steps = this.stepsOf(this.plan, seen);
        if (this.native) for (const n of this.nodes.values()) if (n.rec) x.ms_node_set_silent(n.rec, n.silent ? 1 : 0);
        // like ms_node_set_silent: only the last sample of the previous block counts as live (it is
        // what a source back in a loop gives first)
        for (const n of this.nodes.values()) {
            if (!n.liveAt) continue;
            n.liveAt.fill(0);
            n.liveAt[BLOCK - 1] = n.silent ? 0 : 1;
        }
    }

    // With nodes fed from other threads (stand-ins): what doesn't depend on them renders first, so
    // the workers render meanwhile, and of that first what feeds other threads (taps), so they
    // can start early. Keeps the dependency order (the plan's sources come first).
    overlap(plan) {
        if (!this.pool && !this.sinks.size) return plan;
        const late = new Set();
        const early = [];
        const rest = [];
        for (const e of plan) {
            const ms = e.members ?? [e];
            if (ms.some((n) => n.srcs.some((s) => s.stand || late.has(s)))) {
                for (const n of ms) late.add(n);
                rest.push(e);
            } else early.push(e);
        }
        const feeds = new Set();
        for (let i = early.length - 1; i >= 0; i--) {
            const ms = early[i].members ?? [early[i]];
            if (ms.some((n) => n.taps || feeds.has(n))) for (const n of ms) for (const s of [n, ...n.srcs]) feeds.add(s);
        }
        const first = early.filter((e) => feeds.has(e.members?.[0] ?? e));
        if (!rest.length && !first.length) return plan;
        return [...first, ...early.filter((e) => !feeds.has(e.members?.[0] ?? e)), ...rest];
    }

    // Step 2 as steps: { fetch: stand-ins } before their first reader, runs of plan entries
    // ({ prog }: one native program, { js }) and { publish: nodes with taps } after them.
    // Taps of nodes outside the plan publish silence first.
    stepsOf(plan, seen) {
        const steps = [];
        const idle = [...this.nodes.values()].filter((n) => n.taps && !(n.audio && seen.has(n) && !n.link));
        if (idle.length) steps.push({ publish: idle });
        let run = [];
        const close = () => {
            if (!run.length) return;
            steps.push(this.native ? { prog: this.program(run) } : { js: run });
            run = [];
        };
        const fetched = new Set();
        for (const e of plan) {
            const ms = e.members ?? [e];
            const need = [];
            for (const n of ms) for (const s of n.srcs) if (s.stand && !fetched.has(s)) { fetched.add(s); need.push(s); }
            if (need.length) { close(); steps.push({ fetch: need }); }
            run.push(e);
            const pub = ms.filter((n) => n.taps);
            if (pub.length) { close(); steps.push({ publish: pub }); }
        }
        close();
        return steps;
    }

    // A native program of plan entries (cpp/engine.cpp ms_run). Non-native sources outside the
    // render order are silent placeholders, so carrier input numbering stays the same in native
    // and mixed graphs. A loop group is [0, member count, then per member: GNode*, source count,
    // and per source GNode* and 0 outside the group / 1 inside / 2 inside, previous sample].
    program(entries) {
        const words = [entries.length];
        for (const e of entries) {
            if (!e.members) {
                words.push(e.rec, e.srcs.length, ...e.srcs.map((s) => s.rec));
                continue;
            }
            words.push(0, e.members.length);
            for (const n of e.members) {
                words.push(n.rec, n.loopSrcs.length);
                for (const l of n.loopSrcs) words.push(l.s.rec, l.inner ? (l.back ? 2 : 1) : 0);
            }
        }
        const prog = this.heap.alloc(words.length * 4);
        new Int32Array(this.heap.memory.buffer, prog, words.length).set(words);
        this.progs.push(prog);
        return prog;
    }

    // The render plan: the order with every sound loop (a strongly connected part, Tarjan) replaced
    // by one group { members } at the place of its last member. Depth-first order puts every
    // source of a group from outside before that place, and no node between two members depends
    // on a member (it would be part of the loop).
    loops(order) {
        const at = new Map(order.map((n, i) => [n, i]));
        for (const n of this.nodes.values()) { n.loop = null; n.loopSrcs = null; n.tune = null; }
        this.tuned = [];
        const num = new Map();
        const low = new Map();
        const stack = [];
        const on = new Set();
        const groups = [];
        const strong = (n) => {
            num.set(n, num.size);
            low.set(n, num.get(n));
            stack.push(n);
            on.add(n);
            for (const s of n.srcs) {
                if (!at.has(s)) continue;
                if (!num.has(s)) {
                    strong(s);
                    low.set(n, Math.min(low.get(n), low.get(s)));
                } else if (on.has(s)) low.set(n, Math.min(low.get(n), num.get(s)));
            }
            if (low.get(n) !== num.get(n)) return;
            const part = [];
            let m;
            do { m = stack.pop(); on.delete(m); part.push(m); } while (m !== n);
            if (part.length > 1 || n.srcs.includes(n)) groups.push(part);
        };
        for (const n of order) if (!num.has(n)) strong(n);
        if (!groups.length) { this.untune(); return order; }
        const last = new Map();
        for (const part of groups) {
            const members = part.sort((a, b) => at.get(a) - at.get(b));
            const group = { members };
            members.forEach((n, i) => { n.loop = group; n.rank = i; });
            for (const n of members) {
                n.loopSrcs = n.srcs.map((s) => ({ s, inner: s.loop === group, back: s.loop === group && s.rank >= n.rank }));
                if (!n.one) {
                    if (this.heap) n.onePtr = this.heap.alloc(6 * 4);
                    n.one = this.oneBuffers(n.onePtr);
                    n.liveAt = new Uint8Array(BLOCK);
                }
            }
            last.set(members[members.length - 1], group);
            for (const n of members) if (n.kind === 'delay') this.tuneOf(n, group);
        }
        this.untune();
        const plan = [];
        for (const n of order) {
            if (!n.loop) plan.push(n);
            else if (last.has(n)) plan.push(last.get(n));
        }
        return plan;
    }

    // The shortest cycle from a DELAY back to itself inside its loop group (breadth-first): the
    // samples its back steps add (a source at or after its destination in the group gives its
    // previous sample) and the FILTERs on it.
    tuneOf(d, group) {
        const prev = new Map();
        const queue = [d];
        for (let qi = 0; qi < queue.length && !prev.has(d); qi++) {
            const a = queue[qi];
            for (const b of a.dsts) {
                if (b.loop !== group || prev.has(b)) continue;
                prev.set(b, a);
                if (b === d) break;
                queue.push(b);
            }
        }
        if (!prev.has(d)) return;
        const filters = [];
        let back = 0;
        let b = d;
        do {
            const a = prev.get(b);
            if (a.rank >= b.rank) back++;
            if (a.kind === 'filter') filters.push(a);
            b = a;
        } while (b !== d);
        d.tune = { filters, back, key: null };
        this.tuned.push(d);
    }

    // a DELAY that left its loop gets the plain one-sample correction back
    untune() {
        for (const n of this.nodes.values()) {
            if (n.kind !== 'delay' || n.tune || n.loopSent === 1) continue;
            n.loopSent = 1;
            n.k.param('loop', 1);
        }
    }

    // `loop` of every DELAY in a sound loop for this quantum (see the header); recomputed only when
    // the note's pitch, Loop Tuning or a controller of a FILTER on the cycle changed
    tuneLoops() {
        for (const n of this.tuned) {
            const t = n.tune;
            const on = (n.values.tune ?? 1) >= 0.5;
            let key = `${n.notePitch}|${on}`;
            if (on) for (const f of t.filters) {
                const v = f.values;
                key += `|${v.type},${v.slope},${v.cutoff},${v.resonance},${v.gain},${v.vowel},${v.mix}`;
            }
            if (key === t.key) continue;
            t.key = key;
            let loop = t.back;
            if (on) {
                const hz = noteHz(n.notePitch);
                for (const f of t.filters) loop += filterPhaseDelay(f.values, hz, sampleRate);
            }
            if (loop === n.loopSent) continue;
            n.loopSent = loop;
            n.k.param('loop', loop);
        }
    }

    // One sound-loop group, sample by sample (see the header).
    renderLoop({ members }) {
        for (const n of members) n.silent = true;
        for (let i = 0; i < BLOCK; i++) {
            const prev = i ? i - 1 : BLOCK - 1;
            for (const n of members) {
                let o = n.one;
                const carrier = n.carrierInputs ? n.srcs[n.k.carrier] : null;
                let live = 0;
                let carried = false;
                o.inL[0] = 0;
                o.inR[0] = 0;
                for (const { s, inner, back } of n.loopSrcs) {
                    const j = back ? prev : i;
                    if (inner ? !s.liveAt[j] : s.silent) continue;
                    const [a, b] = s.outs[0];
                    if (s === carrier) { o.car[0][0] = a[j]; o.car[1][0] = b[j]; carried = true; }
                    else { o.inL[0] += a[j]; o.inR[0] += b[j]; live++; }
                }
                let on;
                if (n.carrierInputs) {
                    n.carrierInputs[0] = carried ? o.car : NO_INPUT[0];
                    n.carrierInputs[1] = live ? o.ins[0] : NO_INPUT[0];
                    on = n.k.process(n.carrierInputs, o.outs) !== false;
                } else if (!live && (n.passive || n.k.dormant)) on = false;
                else on = n.k.process(live ? o.ins : NO_INPUT, o.outs) !== false;
                if (this.heap?.grown()) { this.remap(); o = n.one; }
                const [L, R] = n.outs[0];
                L[i] = on ? o.outL[0] : 0;
                R[i] = on ? o.outR[0] : 0;
                n.liveAt[i] = on ? 1 : 0;
                if (on) n.silent = false;
            }
        }
    }

    modulate(m, x) {
        if (m.through && m.k.mode > 0) return;
        const { outMin, outMax, amp, outSmooth } = m.depth;
        const y = 0.5 + (x - 0.5) * (amp / 100);
        const pos = (outMin + (outMax - outMin) * y) / 100;
        const smoothing = outSmooth > 0;
        const alpha = smoothing ? -Math.expm1(-BLOCK * 1000 / (sampleRate * outSmooth)) : 1;
        for (const r of m.routes) {
            // a route with its own range (MULTICTL): Out Min..Out Max is mapped once more onto lo..hi
            let at = pos;
            if (r.lo !== null) {
                const lo = m.depth[r.lo] ?? 0;
                at = (lo + ((m.depth[r.hi] ?? 100) - lo) * pos) / 100;
            }
            at = Math.min(1, Math.max(0, at));
            if (smoothing) {
                if (!Number.isFinite(r.smoothed)) {
                    const initial = toNorm(r, r.node.values[r.id]);
                    r.smoothed = Number.isFinite(initial) ? Math.min(1, Math.max(0, initial)) : at;
                }
                r.smoothed = Math.abs(at - r.smoothed) < 1e-9 ? at : r.smoothed + (at - r.smoothed) * alpha;
            } else r.smoothed = at;
            const v = fromNorm(r, r.smoothed);
            if (v === r.last) continue;
            r.last = v;
            r.node.k.param(r.id, v);
            if (r.node.through && r.id === 'mode') this.dirty = true;
            r.node.values[r.id] = v;
            if (isDepth(r.node, r.id)) r.node.depth[r.id] = v; // LFO -> LFO depth
            this.pending.add(r);
        }
    }

    // Renders one quantum into L/R (R may be L for mono).
    render(L, R) {
        if (this.dirty) this.rebuild();
        if (this.heap?.grown()) this.remap(); // after rebuild: it may allocate
        for (const m of this.mods) {
            if (m.audioInput) continue;
            m.k.process(NO_INPUT, m.outs);
            const x = m.k.value;
            if (x !== null && x !== undefined && m.routes.length) this.modulate(m, x);
        }
        if (this.tuned.length) this.tuneLoops();
        // A modulated wavetable Block Size can replace its prepared layout and grow the heap.
        if (this.heap?.grown()) this.remap();
        if (this.native) for (const n of this.order) n.k.prepareInput?.();
        if (this.pool) this.pool.begin(++this.block);
        const x = this.x;
        for (const st of this.steps) {
            if (st.prog) {
                x.ms_run(st.prog, BLOCK);
                // First-use voice tables can grow WASM memory while rendering, before worker exports.
                if (this.heap.grown()) this.remap();
            } else if (st.js) for (const n of st.js) {
                this.renderEntry(n);
                if (this.heap?.grown()) this.remap();
            }
            else if (st.fetch) for (const n of st.fetch) {
                n.silent = n.stand.io.fetch(n.stand.slot, n.outs[0]);
                if (this.native && n.rec) x.ms_node_set_silent(n.rec, n.silent ? 1 : 0);
            } else for (const n of st.publish) {
                const silent = this.native && n.rec ? !!x.ms_node_silent(n.rec) : n.silent;
                for (const t of n.taps) t.io.publish(t.slot, n.outs[0], silent);
            }
        }
        if (this.native) this.master.silent = !!x.ms_node_silent(this.master.rec);
        // Apply after rendering: audio-derived control feeds the next quantum, including feedback
        // to its own source, without a circular audio dependency or insertion-order differences.
        for (const m of this.mods) if (m.audioInput && m.routes.length) this.modulate(m, m.k.value);
        if (this.heap?.grown()) this.remap();
        if (this.scopeH.length) this.scope();
        if (this.analysis) {
            const n = this.nodes.get(this.analysis.h);
            const silent = !n || !n.audio || (this.native && n.rec ? this.x.ms_node_silent(n.rec) : n.silent);
            this.analysis.push(silent ? null : n.outs[0][0], silent ? null : n.outs[0][1]);
        }
        if (this.recordings.size) for (const [h, capture] of this.recordings) {
            const { node, buffer, mono, stereo } = capture;
            const silent = this.native && node.rec ? this.x.ms_node_silent(node.rec) : node.silent;
            const input = silent ? this.recordSilence : node.outs[0];
            const { start, end, stop } = capture.window ?? { start: 0, end: BLOCK, stop: false };
            mono[0] = input[0].subarray(start, end);
            stereo[0] = mono[0];
            stereo[1] = input[1].subarray(start, end);
            if ((end > start && !buffer.write(buffer.channels === 1 ? mono : stereo)) || stop) {
                if (stop) buffer.stop();
                this.recordings.delete(h);
                this.dirty = true;
            }
        }
        const m = this.master;
        if (m.silent) {
            L.fill(0);
            if (R !== L) R.fill(0);
        } else if (R !== L) {
            L.set(m.outs[0][0]);
            R.set(m.outs[0][1]);
        } else {
            const [a, b] = m.outs[0];
            for (let i = 0; i < L.length; i++) L[i] = 0.5 * (a[i] + b[i]);
        }
        this.checkNotes();
    }

    // one plan entry in JS: a node or a sound-loop group (see the header)
    renderEntry(n) {
        if (n.members) { this.renderLoop(n); return; }
        if (n.carrierInputs) {
            const carrier = n.srcs[n.k.carrier];
            let live = 0;
            let last = null;
            for (const s of n.srcs) if (s !== carrier && !s.silent) { live++; last = s; }
            n.carrierInputs[0] = carrier && !carrier.silent ? carrier.outs[0] : NO_INPUT[0];
            n.carrierInputs[1] = live === 0 ? NO_INPUT[0] : live === 1 ? last.outs[0] : this.sum(n, carrier)[0];
            n.silent = n.k.process(n.carrierInputs, n.outs) === false;
            return;
        }
        let live = 0;
        let last = null;
        for (const s of n.srcs) if (!s.silent) { live++; last = s; }
        if (!live && n.passive) { n.silent = true; return; }
        if (!live && n.k.dormant) { n.silent = true; return; }
        let ins = NO_INPUT;
        if (live === 1) ins = last.outs;
        else if (live > 1) ins = this.sum(n);
        n.silent = n.k.process(ins, n.outs) === false;
    }

    // Cable scope points of this quantum: per watched node SCOPE_PTS means of (L+R)/2 over
    // SCOPE_DECIM samples; 0 while silent or gone. Modulators give their value for the whole
    // quantum (LFO bipolar -1..1, others 0..1).
    scope() {
        const H = this.scopeH;
        const nH = H.length;
        const buf = this.scopeBuf;
        const clip = this.scopeClip;
        const native = this.native ? this.x : null;
        if (this.scopeN + SCOPE_PTS > SCOPE_MAX) this.scopeN = 0; // nobody reads: start over
        const at = this.scopeN;
        let loud = false;
        for (let i = 0; i < nH; i++) {
            const n = this.nodes.get(H[i]);
            let a = null, b = null, c = 0;
            if (n?.modulator && !(n.through && n.k.mode > 0)) {
                const x = n.k.value;
                if (x !== null && x !== undefined) c = n.kind === 'lfo' ? 2 * x - 1 : x;
                if (!Number.isFinite(c)) c = 0;
            } else if (n && !(native && n.rec ? native.ms_node_silent(n.rec) : n.silent)) {
                [a, b] = n.outs[0];
                if (!clip[i]) for (let j = 0; j < BLOCK; j++) if (Math.abs(a[j]) > 1 || Math.abs(b[j]) > 1) { clip[i] = 1; break; }
            }
            for (let p = 0; p < SCOPE_PTS; p++) {
                let v = c;
                if (a) {
                    let s = 0;
                    for (let j = p * SCOPE_DECIM, e = j + SCOPE_DECIM; j < e; j++) s += a[j] + b[j];
                    v = s * (0.5 / SCOPE_DECIM);
                    if (!Number.isFinite(v)) v = 0;
                }
                buf[(at + p) * nH + i] = v;
                if (v !== 0) loud = true;
            }
        }
        this.scopeN += SCOPE_PTS;
        this.scopeQuiet = loud ? 0 : this.scopeQuiet + SCOPE_PTS;
    }

    sum(n, skip = null) {
        const [L, R] = n.sums[0]; // allocated by rebuild()
        L.fill(0);
        R.fill(0);
        for (const s of n.srcs) {
            if (s === skip || s.silent) continue;
            const [a, b] = s.outs[0];
            for (let i = 0; i < BLOCK; i++) { L[i] += a[i]; R[i] += b[i]; }
        }
        return n.sums;
    }

    // Message for the main thread: { time, mods: [handle, controller id, value, ...],
    // scope?: { h: [handles], n: points, v: Float32Array [point][node], clip: Uint8Array [node] } },
    // or null when there is
    // nothing to tell. withScope = false keeps the scope points for a later report (the worklet
    // sends them at display rate, modulation and clock at full rate).
    report(time, withScope = true) {
        this.checkNotes();
        let scope = null;
        if (withScope && this.scopeN > 0) {
            const H = this.scopeH;
            // sent while the batch starts within SCOPE_QUIET silent points
            if (this.scopeQuiet - this.scopeN <= SCOPE_QUIET) scope = { h: H, n: this.scopeN, v: this.scopeBuf.slice(0, this.scopeN * H.length), clip: this.scopeClip.slice() };
            this.scopeN = 0;
            this.scopeClip.fill(0);
        }
        let meters = null;
        for (const n of this.meters) {
            const v = n.k.meter;
            if (!(Math.abs(v - n.meterSent) < 0.01)) (meters ??= []).push(n.h, (n.meterSent = v));
        }
        if (!this.pending.size && !this.clock && !scope && !meters && !this.ended.length) return null;
        const mods = [];
        for (const r of this.pending) mods.push(r.node.h, r.id, r.last);
        this.pending.clear();
        const r = { time, mods };
        if (scope) r.scope = scope;
        if (meters) r.meters = meters;
        if (this.ended.length) { r.ended = this.ended; this.ended = []; }
        return r;
    }
}
