// Run: node test/patch.test.mjs   (uses a mock Web Audio graph)
import assert from 'node:assert/strict';

import { dspTestHost } from './dsphost.mjs';
import { patchControllersView } from '../src/mapdialog.js';
import { createPatchMonitor } from '../src/patchmonitor.js';
import { paramsOf, controllerAt, controllerNumber, fromNorm, toNorm } from '../src/params.js';

const mod = (j, id) => j.modules.find((m) => m.id === id);

{
    const previousDocument = globalThis.document;
    globalThis.document = {
        createElement: (tag) => ({
            tagName: tag, children: [],
            append(...children) { this.children.push(...children); },
        }),
    };
    try {
        let opened = 0, edited = 0;
        const view = patchControllersView({ state: { maps: [] } }, {
            open: () => opened++, edit: () => edited++,
        });
        const [actions, info] = view.el.children;
        assert.equal(actions.className, 'map-actions', 'both Patch actions share one row');
        assert.deepEqual(actions.children.map((b) => b.textContent), ['Controllers…', 'Edit Patch...']);
        actions.children[0].onclick();
        assert.deepEqual([opened, edited], [1, 0], 'Controllers still opens only its dialog');
        actions.children[1].onclick();
        assert.deepEqual([opened, edited], [1, 1], 'Edit Patch invokes patch navigation');
        assert.match(info.textContent, /Map controllers/);
        const mappedView = patchControllersView({ state: { maps: [{}] } }, { open() {}, edit() {} });
        assert.match(mappedView.el.children[1].textContent, /numbered from 11/);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
    }
}

const ctx = { currentTime: 0 };
const { dsp, graph, render, kernel } = dspTestHost();

const { PatchRuntime } = await import('../src/patch.js');
const { getModule, modules: moduleTypes } = await import('../src/modules/index.js');
const engine = {
    ctx, dsp,
    createPatch(sink) { return PatchRuntime.create(this, sink); },
};

// Audio cables into OSC supply modulation, without requiring the oscillator to be monophonic.
{
    const { dsp: audio, render: tick, kernel: getKernel } = dspTestHost();
    const r = await PatchRuntime.create({ ctx, dsp: audio }, audio.destination);
    const modulator = await r.addModule('OSC');
    const carrier = await r.addModule('OSC', { values: { wave: 0, frequencyModulation: 100 } });
    getKernel(modulator.inst.node).process = (_input, out) => {
        out[0][0].fill(1); out[0][1].fill(1); return true;
    };
    assert.ok(r.connect(modulator.id, carrier.id));
    assert.ok(r.connect(carrier.id, 0));
    carrier.inst.noteOn(1, 69, 1);
    carrier.inst.noteOn(2, 81, 1);
    tick();
    const voices = getKernel(carrier.inst.node).voices;
    assert.ok(Math.abs(voices[0].phase - (128 * 540 / sampleRate) % 1) < 1e-12);
    assert.ok(Math.abs(voices[1].phase - (128 * 980 / sampleRate) % 1) < 1e-12);
    r.destroy();
}

// Controller descriptions must not recursively follow control cables around a cycle.
{
    const { dsp: audio, graph: g, render: tick } = dspTestHost();
    const e = { ctx, dsp: audio };
    const r = await PatchRuntime.create(e, audio.destination);
    for (const def of moduleTypes) await r.addModule(def.type);
    const entries = [...r.modules.values()];
    const sound = entries.find((m) => m.def.type === 'SOUND2CTL');
    const modulators = entries.filter((m) => m.def.modulator && m !== sound);
    for (const m of modulators) {
        assert.equal(r.connect(m.id, sound.id), true, `${m.def.type} -> SOUND2CTL`);
        assert.equal(r.connect(sound.id, m.id), true, `SOUND2CTL -> ${m.def.type}`);
    }
    const describe = (rt) => {
        for (const m of rt.modules.values()) {
            for (const p of paramsOf(m)) {
                assert.ok(Number.isFinite(p.max), `${m.def.type}.${p.id}: finite range`);
                if (p.format) assert.equal(typeof p.format(m.values[p.id], m.values), 'string');
            }
        }
    };
    describe(r);
    const lfo = entries.find((m) => m.def.type === 'LFO');
    const soundParams = paramsOf(sound);
    const controller = paramsOf(lfo).find((p) => p.id === 'outController');
    assert.equal(controller.max, Math.max(...soundParams.map(controllerNumber)));
    assert.equal(controller.format(0), '0 · Audio Rate (Hz)');
    assert.equal(g.nodes.get(lfo.ctl.h).routes[0].node.h, sound.ctl.h, 'cycle still routes real modulation');
    tick(32);
    assert.ok(Number.isFinite(sound.values.rate), 'cyclic modulation renders and reports values');
    const saved = r.toJSON();
    const copy = await PatchRuntime.create(e, audio.destination);
    await copy.load(saved);
    assert.deepEqual(copy.cables, r.cables, 'cyclic control cables survive reload');
    describe(copy);
    tick(8);
    r.disconnect(r.cables.find((c) => c.from === sound.id && c.to === lfo.id));
    assert.equal(r.connect(sound.id, lfo.id), true, 'cycle can be disconnected and reconnected');
    r.removeModule(sound.id);
    describe(r);
    copy.destroy();
    r.destroy();
}

// % controllers move in 0.01 % steps: old projects (1 % / 0.1 % values) load unchanged, and finer
// values survive saving and reloading.
{
    const { dsp: audio } = dspTestHost();
    const e = { ctx, dsp: audio };
    const old = {
        MULTIMIDI: { velocity: 0.73, velDrift: 0.12, phase: 0.25 },
        REVERB: { mix: 0.3, damp: 0.57, size: 0.123 },
        ADSR: { sustain: 42, outMax: 87 },
        OSC: { duty: 33.3, atkCurve: -37 },
        IMAGESAMPLER: { redLeft: -64, x: 12.5 },
    };
    const r = await PatchRuntime.create(e, audio.destination);
    for (const type of Object.keys(old)) await r.addModule(type);
    const saved = r.toJSON();
    for (const m of saved.modules) Object.assign(m.values, old[m.type] ?? {});
    const copy = await PatchRuntime.create(e, audio.destination);
    await copy.load(saved);
    for (const m of copy.modules.values()) {
        for (const [id, v] of Object.entries(old[m.def.type] ?? {})) assert.equal(m.values[id], v, `${m.def.type}.${id} loads unchanged`);
    }
    const multi = [...copy.modules.values()].find((m) => m.def.type === 'MULTIMIDI');
    const velocity = paramsOf(multi).find((p) => p.id === 'velocity');
    assert.equal(velocity.format(0.73), '73 %', 'whole percentages read as before');
    assert.equal(velocity.format(0.7345), '73.45 %');
    assert.equal(fromNorm(velocity, 0.73456), 0.7346, '0.01 % steps');
    copy.setParam(multi.id, 'velocity', 0.7345);
    const again = await PatchRuntime.create(e, audio.destination);
    await again.load(copy.toJSON());
    assert.equal([...again.modules.values()].find((m) => m.def.type === 'MULTIMIDI').values.velocity, 0.7345, 'fine value survives reload');
    for (const x of [r, copy, again]) x.destroy();
}

// Target metadata still includes dynamic controllers on MULTICTL and nested Patches.
{
    const { dsp: audio } = dspTestHost();
    const r = await PatchRuntime.create({ ctx, dsp: audio }, audio.destination);
    const lfo = await r.addModule('LFO');
    const multi = await r.addModule('MULTICTL');
    const sound = await r.addModule('SOUND2CTL');
    r.connect(multi.id, sound.id);
    r.setState(multi.id, { routes: [{ to: sound.id, param: 'rate', key: 1 }] });
    r.connect(lfo.id, multi.id);
    r.connect(sound.id, lfo.id);
    let out = paramsOf(lfo).find((p) => p.id === 'outController');
    assert.equal(out.max, 4, 'MULTICTL route range controllers remain available in a cycle');
    assert.equal(out.format(4), `4 · #${sound.id} Audio Rate (Hz) Max`);
    const folder = await r.addModule('PATCH');
    const inner = await folder.inst.patch.addModule('SOUND2CTL');
    r.setState(folder.id, { maps: [
        { key: 'map1', module: inner.id, param: 'rate' },
        { key: 'map2', module: inner.id, param: 'outController' },
    ] });
    folder.inst.patch.connect(inner.id, 0);
    r.connect(folder.id, lfo.id);
    r.connect(lfo.id, folder.id);
    out = paramsOf(lfo).find((p) => p.id === 'outController');
    assert.equal(out.max, 12, 'Patch mapped controller numbers survive target inspection');
    assert.equal(out.format(11), '11 · — / Audio Rate (Hz)');
    assert.equal(out.format(12), '12 · — / Out Controller');
    assert.equal(paramsOf(folder).find((p) => p.id === 'map2').max,
        Math.max(...paramsOf(lfo).map(controllerNumber)), 'mapped Out Controller retains its dynamic range');
    r.destroy();
}

// editsJSON (unsaved-changes check) leaves out controllers that move by themselves: driven by a
// modulator (inside a Patch too, with the Patch's mapped controller following it) or an automation clip.
{
    const { dsp: audio } = dspTestHost();
    const r = await PatchRuntime.create({ ctx, dsp: audio }, audio.destination);
    const osc = await r.addModule('OSC');
    const folder = await r.addModule('PATCH');
    const inner = folder.inst.patch;
    const iosc = await inner.addModule('OSC');
    const lfo = await inner.addModule('LFO');
    const duty = controllerNumber(paramsOf(iosc).find((p) => p.id === 'duty'), paramsOf(iosc).findIndex((p) => p.id === 'duty'));
    inner.connect(lfo.id, iosc.id);
    inner.setParam(lfo.id, 'outController', duty);
    r.setState(folder.id, { maps: [{ key: 'map1', module: iosc.id, param: 'duty' }] });
    const gain = paramsOf(osc).findIndex((p) => p.id === 'gain');
    const song = { clips: [{ kind: 'auto', target: osc.id, controller: controllerNumber(paramsOf(osc)[gain], gain) }] };
    const { json } = r.editsJSON(song);
    const innerJSON = mod(json, folder.id).patch;
    assert.equal('duty' in mod(innerJSON, iosc.id).values, false, 'LFO-driven controller left out');
    assert.equal('wave' in mod(innerJSON, iosc.id).values, true, 'other controllers kept');
    assert.equal('map1' in mod(json, folder.id).values, false, 'mapped controller following a driven one left out');
    assert.equal('gain' in mod(json, osc.id).values, false, 'automated controller left out');
    assert.equal('duty' in mod(mod(r.toJSON(), folder.id).patch, iosc.id).values, true, 'the saved file keeps them');
    r.destroy();
}

// All Out Controller modules expose/save output smoothing without renumbering old controllers.
{
    const types = ['LFO', 'ADSR', 'ENVELOPE', 'VELOCITY2CTL', 'PHASE2CTL', 'PITCH2CTL', 'SOUND2CTL'];
    const { dsp: audio, graph: g, render: tick } = dspTestHost();
    const e = { ctx, dsp: audio };
    const r = await PatchRuntime.create(e, audio.destination);
    for (const type of types) {
        const m = await r.addModule(type);
        const ps = paramsOf(m);
        const outIndex = ps.findIndex(p => p.id === 'outController');
        assert.deepEqual(ps.slice(outIndex, outIndex + 4).map(p => p.id), ['outController', 'outMin', 'outMax', 'outSmooth'], `${type}: stable Out controller block`);
        assert.equal(m.values.outSmooth, 0, `${type}: old patches keep smoothing off`);
        r.setParam(m.id, 'outSmooth', 50);
        assert.equal(g.nodes.get(m.ctl.h).depth.outSmooth, 50);
    }
    const saved = r.toJSON();
    const copy = await PatchRuntime.create(e, audio.destination);
    await copy.load(saved);
    for (const m of copy.modules.values()) if (types.includes(m.def.type)) {
        assert.equal(m.values.outSmooth, 50);
        assert.equal(g.nodes.get(m.ctl.h).depth.outSmooth, 50, 'saved smoothing reaches DSP on load');
    }
    // Reproduce the sweeping patch's envelope -> duty and note-reset LFO -> Out Max chain.
    const env = [...r.modules.values()].find(m => m.def.type === 'ENVELOPE');
    const lfo = [...r.modules.values()].find(m => m.def.type === 'LFO');
    const osc = await r.addModule('OSC', { values: { duty: 10.5 } });
    r.setState(env.id, { points: [{ x: 0, y: 1, r: 0 }, { x: 1, y: 0.13, r: 0 }] });
    r.setParam(env.id, 'outController', 2);
    r.setParam(lfo.id, 'outController', 4);
    r.setParam(lfo.id, 'outMin', 73);
    r.setParam(lfo.id, 'outMax', 100);
    r.connect(env.id, osc.id);
    r.connect(lfo.id, env.id);
    tick(94);
    const before = g.nodes.get(osc.ctl.h).values.duty;
    assert.equal(before, 10.5, 'idle envelope leaves the saved duty untouched even while the LFO changes its trim');
    // the duty per block for a few blocks after a note (LFO and ENVELOPE both restart on it)
    const play = (id) => {
        lfo.inst.noteOn(id, 60, 1, 0);
        env.inst.noteOn(id, 60, 1, 0);
        const trace = [];
        for (let b = 0; b < 30; b++) { tick(1); trace.push(g.nodes.get(osc.ctl.h).values.duty); }
        tick(Math.ceil(1.2 * 48000 / 128)); // the curve (1000 ms) finishes and stops modulation
        lfo.inst.noteOff(id);
        env.inst.noteOff(id);
        return trace;
    };
    const first = play(101);
    assert.ok(Math.abs(first[1] - before) < first[29] - before, `the duty glides up with Out Smooth: ${before} -> ${first[1]} -> ${first[29]}`);
    const held = g.nodes.get(osc.ctl.h).values.duty;
    tick(94);
    assert.equal(g.nodes.get(osc.ctl.h).values.duty, held, 'completed envelope leaves duty untouched while its trim keeps changing');
    const second = play(102);
    assert.ok(Math.abs(second[1] - held) < second[29] - held, `retrigger resumes smoothed modulation: ${held} -> ${second[1]} -> ${second[29]}`);
    r.setParam(osc.id, 'duty', 37);
    tick(94);
    assert.equal(g.nodes.get(osc.ctl.h).values.duty, 37, 'manual duty edits remain intact after the envelope finishes');
    copy.destroy();
    r.destroy();
}

// Converter controller 1 stays vacant; saved output routes and automation retain their numbers.
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    for (const type of ['VELOCITY2CTL', 'PHASE2CTL', 'PITCH2CTL', 'SOUND2CTL']) {
        const m = await r.addModule(type, { values: { smooth: 500, outMin: 12, outMax: 88, outSmooth: 100 } });
        assert.equal('smooth' in m.values, false, `${type}: old source smoothing is not restored`);
        assert.equal(r.automate('gap', m.id, 1, 1), false, `${type}: old controller 1 is unavailable`);
        assert.equal(r.automate('min', m.id, 3, 0.25), true);
        assert.equal(r.automate('max', m.id, 4, 0.75), true);
        assert.equal(r.automate('smooth', m.id, 5, 0.1), true);
        assert.deepEqual([m.values.outMin, m.values.outMax, m.values.outSmooth], [25, 75, 500]);
        const source = await r.addModule('LFO', { values: { outController: 1 } });
        assert.ok(r.connect(source.id, m.id));
        assert.equal(r.isDriven(m.id, 'outController'), false, `${type}: number 1 does not route to number 2`);
        r.setParam(source.id, 'outController', 3);
        assert.equal(r.isDriven(m.id, 'outMin'), true, `${type}: number 3 still routes to Out Min`);
    }
    const copy = await PatchRuntime.create(engine, dsp.destination);
    await copy.load(r.toJSON());
    for (const m of copy.modules.values()) if (['VELOCITY2CTL', 'PHASE2CTL', 'PITCH2CTL', 'SOUND2CTL'].includes(m.def.type)) {
        assert.equal('smooth' in m.values, false);
        assert.equal(m.values.outSmooth, 500);
        assert.equal(copy.automate('gap', m.id, 1, 1), false);
    }
    copy.destroy();
    r.destroy();
}

// Monitoring is view-only: uncabled patches play through the main Output while open.
{
    const { dsp: audio, render: tick } = dspTestHost();
    const e = { ctx, dsp: audio };
    const r = await PatchRuntime.create(e, audio.destination);
    const monitor = createPatchMonitor(r);
    const p = await r.addModule('PATCH');
    const inner = p.inst.patch;
    const voice = await inner.addModule('OSC');
    inner.connect(voice.id, 0);
    voice.inst.noteOn(1, 60, 1);
    const peak = () => Math.max(...tick(8).L.map(Math.abs));
    const rootPath = [{ patch: r }];
    const path = [...rootPath, { patch: inner, id: p.id }];
    const output = r.modules.get(0).inst.input;

    assert.equal(peak(), 0, 'an uncabled Patch is silent in Main');
    const saved = JSON.stringify(r.toJSON());
    monitor.setPath(path);
    const monitorBus = [...p.inst.node.out][0];
    assert.ok(monitorBus.out.has(output));
    assert.ok(peak() > 0.01, 'the inner oscillator is audible while editing');
    assert.equal(JSON.stringify(r.toJSON()), saved, 'monitoring does not change the project');
    r.setParam(0, 'volume', 0);
    tick(60); // the Output smooths volume changes
    assert.equal(peak(), 0, 'monitoring respects main master volume');
    r.setParam(0, 'volume', 0.8);
    monitor.setPath(rootPath);
    assert.equal(peak(), 0, 'leaving the Patch stops monitoring');
    monitor.setPath(path);
    r.connect(p.id, 0);
    assert.ok(!p.inst.node.out.has(monitorBus), 'a direct Output cable replaces the monitor');
    assert.ok(p.inst.node.out.has(output), 'the direct Output cable stays connected');
    assert.ok(peak() > 0.01, 'the direct Output cable remains audible');
    r.disconnect(r.cables.find((c) => c.from === p.id));
    assert.ok(p.inst.node.out.has(monitorBus), 'monitoring returns after removing the Output cable');

    const reverb = await r.addModule('REVERB', { values: { level: 0 } });
    monitor.setPath(rootPath);
    r.connect(p.id, reverb.id);
    monitor.setPath(path);
    assert.equal(peak(), 0, 'a connected Patch without a route to Output is not monitored');
    r.connect(reverb.id, 0);
    assert.ok(!p.inst.node.out.has(monitorBus), 'connecting the Patch removes direct monitoring');
    assert.equal(peak(), 0, 'connected audio goes through the effect without a dry bypass');
    r.setParam(reverb.id, 'level', 1);
    assert.ok(peak() > 0.001, 'the connected effect is heard from inside the Patch');
    r.disconnect(r.cables.find((c) => c.from === p.id));
    assert.ok(p.inst.node.out.has(monitorBus), 'disconnecting restores monitoring');

    const input = await r.addModule('OSC');
    r.connect(input.id, p.id);
    assert.ok(!p.inst.node.out.has(monitorBus), 'an incoming cable also disables monitoring');
    r.disconnect(r.cables.find((c) => c.from === input.id));

    const nested = await inner.addModule('PATCH');
    const nestedPath = [...path, { patch: nested.inst.patch, id: nested.id }];
    monitor.setPath(nestedPath);
    assert.ok(!p.inst.node.out.has(monitorBus));
    assert.ok(nested.inst.node.out.has(monitorBus), 'only the deepest uncabled Patch is monitored');
    inner.connect(nested.id, 0);
    assert.ok(!nested.inst.node.out.has(monitorBus));
    assert.ok(p.inst.node.out.has(monitorBus), 'a connected inner Patch uses its uncabled ancestor');
    r.removeModule(p.id);
    assert.ok(!monitorBus.out.has(output), 'deleting an open Patch clears monitoring');
    monitor.setPath(rootPath);
    r.destroy();
}

const root = await PatchRuntime.create(engine, dsp.destination);
const out = root.modules.get(0);
assert.ok(out.inst.input.out.has(dsp.destination), 'Output feeds destination');
assert.equal(root.removeModule(0), false, 'Output cannot be deleted');

const osc = await root.addModule('OSC', { x: 10, y: 10 });
const sub = await root.addModule('PATCH', { x: 100, y: 10 });
assert.equal(osc.id, 1); assert.equal(sub.id, 2);
assert.ok(root.connect(1, 2)); assert.ok(root.connect(2, 0));
assert.equal(root.connect(1, 2), false, 'no duplicate cable');
assert.equal(root.connect(0, 1), false, 'Output has no output port');
assert.equal(root.connect(2, 1), false, 'audio cycle into OSC is rejected');

// inside the patch: route input to an inner module
const inner = sub.inst.patch;
assert.ok(inner.modules.get(0).def.isOutput);
// default Input Module = 1: the first module inserted inside gets the input (none yet: no route)
assert.equal(sub.values.inputModule, 1);
assert.equal(sub.inst.params()[0].max, 1, 'the range always includes the default');
assert.equal(sub.inst.input.out.size, 0);
assert.ok(inner.modules.get(0).inst.input.out.has(sub.inst.node), 'inner Output feeds patch output');
{
    const fresh = await root.addModule('PATCH');
    const first = await fresh.inst.patch.addModule('DELAY');
    assert.equal(first.id, 1);
    assert.ok(fresh.inst.input.out.has(first.inst.input), 'the first inner module gets the input right away');
    root.setParam(fresh.id, 'inputModule', 0);
    assert.ok(fresh.inst.input.out.has(fresh.inst.patch.modules.get(0).inst.input), 'Input Module 0 = the inner Output (passthrough)');
    root.removeModule(fresh.id);
}
const innerOsc = await inner.addModule('OSC');
const inner2 = await inner.addModule('PATCH');
assert.equal(innerOsc.id, 1);
assert.ok(inner.connect(2, 0));
root.setParam(2, 'inputModule', 2);
assert.ok(sub.inst.input.out.has(inner2.inst.input), 'input routed to module 2');
assert.equal(sub.inst.input.out.size, 1);
assert.equal(sub.inst.params()[0].max, 2);
inner.removeModule(2);
assert.equal(sub.inst.input.out.size, 0, 'route cleared when target deleted');
root.setParam(2, 'inputModule', 0);

// cycles rejected
const sub2 = await root.addModule('PATCH');
assert.ok(root.connect(2, 3)); assert.equal(root.connect(3, 2), false, 'loop rejected');

// save / load round trip incl. nested
const nestedOsc = await inner.addModule('OSC', { values: { polyphony: 5, wave: 4, duty: 25 } });
const samplerNoise = await inner.addModule('OSC', { values: { wave: 10 } });
const splitSine = await inner.addModule('OSC', { values: { wave: 11, duty: 75 } });
root.setParam(0, 'volume', 0.3);
const json = JSON.parse(JSON.stringify(root.toJSON()));
const root2 = await PatchRuntime.create(engine, dsp.destination);
await root2.load(json);
assert.deepEqual(JSON.parse(JSON.stringify(root2.toJSON())), json);
assert.equal(root2.modules.get(0).values.volume, 0.3);
const n2 = root2.modules.get(2).inst.patch.modules.get(nestedOsc.id);
assert.equal(n2.values.polyphony, 5);
assert.equal(n2.values.wave, 4, 'half sine survives saving and loading');
assert.equal(n2.values.duty, 25, 'half sine bow length survives saving and loading');
assert.equal(root2.modules.get(2).inst.patch.modules.get(samplerNoise.id).values.wave, 10, 'Noise (sampler) survives saving and loading');
assert.equal(root2.modules.get(2).inst.patch.modules.get(splitSine.id).values.wave, 11, 'split sine survives saving and loading');
assert.equal(root2.modules.get(2).inst.patch.modules.get(splitSine.id).values.duty, 75, 'split sine duty survives saving and loading');

// deleting a patch module destroys its contents and cables
root.removeModule(2);
assert.equal(root.cables.some((c) => c.from === 2 || c.to === 2), false);

// lowest free module number is reused
assert.deepEqual([...root.modules.keys()].sort(), [0, 1, 3]);
assert.equal((await root.addModule('OSC')).id, 2, 'fills gap at 2');
assert.equal((await root.addModule('OSC')).id, 4, 'then continues after 3');
root.removeModule(1);
root.removeModule(3);
const [c1, c2, c3] = await Promise.all([root.addModule('OSC'), root.addModule('PATCH'), root.addModule('OSC')]);
assert.deepEqual([c1.id, c2.id, c3.id], [1, 3, 5], 'concurrent inserts get distinct lowest ids');
await assert.rejects(root.addModule('OSC', { id: 2 }), /already taken/);
assert.equal((await c2.inst.patch.addModule('OSC')).id, 1, 'numbering is per patch');

// ---- duplicate ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const osc = await r.addModule('OSC', { x: 10, y: 20, values: { polyphony: 3, wave: 1 } });
    const p = await r.addModule('PATCH');
    await p.inst.patch.addModule('OSC', { values: { gain: 0.2 } });
    r.connect(osc.id, 0);
    assert.equal(await r.duplicate(0), null, 'Output cannot be duplicated');
    const c = await r.duplicate(osc.id, { x: 100, y: 200 });
    assert.equal(c.id, 3, 'lowest free number');
    assert.deepEqual([c.x, c.y], [100, 200]);
    assert.deepEqual(c.values, osc.values);
    assert.notEqual(c.values, osc.values, 'values are copied, not shared');
    assert.equal(r.cables.some((k) => k.from === 3 || k.to === 3), false, 'cables not copied');
    const pc = await r.duplicate(p.id);
    assert.notEqual(pc.inst.patch, p.inst.patch, 'nested patch is a separate copy');
    assert.equal(pc.inst.patch.modules.get(1).values.gain, 0.2, 'nested contents copied');
    pc.inst.patch.setParam(1, 'gain', 0.9);
    assert.equal(p.inst.patch.modules.get(1).values.gain, 0.2, 'editing the copy leaves the original');

    // group duplicate keeps internal cables only; Output is skipped
    const flt = await r.addModule('FILTER', { x: 50, y: 50 });
    assert.ok(r.connect(osc.id, flt.id));
    const copies = await r.duplicateMany([0, osc.id, flt.id], 10, 5);
    assert.equal(copies.length, 2, 'Output skipped');
    const [co, cf] = copies;
    assert.deepEqual([co.def.type, cf.def.type], ['OSC', 'FILTER']);
    assert.deepEqual([cf.x, cf.y], [60, 55]);
    assert.ok(r.cables.some((k) => k.from === co.id && k.to === cf.id), 'internal cable copied');
    assert.equal(r.cables.some((k) => k.from === co.id && k.to === 0), false, 'cable to a module outside the group not copied');
    const count = r.modules.size;
    assert.equal(r.removeMany([0, co.id, cf.id]), 2, 'removeMany skips Output');
    assert.equal(r.modules.size, count - 2);
    assert.ok(r.modules.has(0));
}

// ---- Amplifier ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const amp = await r.addModule('AMP');
    const osc = await r.addModule('OSC');
    assert.ok(r.connect(osc.id, amp.id) && r.connect(amp.id, 0), 'audio in and out');
    const k = kernel(amp.inst.node);
    assert.deepEqual(k.t, [1, 1], 'default 1×');
    r.setParam(amp.id, 'amp', 4);
    assert.deepEqual(k.t, [4, 4]);
    r.setParam(amp.id, 'inverse', 1);
    assert.deepEqual(k.t, [-4, -4], 'inverse flips polarity');
    r.setParam(amp.id, 'amp', 0.5);
    assert.deepEqual(k.t, [-0.5, -0.5], 'inverse kept when amplification changes');
    r.setParam(amp.id, 'inverse', 0);
    r.setParam(amp.id, 'pan', -1);
    assert.deepEqual(k.t, [0.5, 0], 'hard left fades the right channel');
    r.setParam(amp.id, 'pan', 0);
    r.setParam(amp.id, 'amp', 2);
    const { panGains } = await import('../src/modules/amp.js');
    assert.deepEqual(panGains(0), [1, 1], 'center is unity on both sides');
    assert.deepEqual(panGains(-1), [1, 0], 'hard left');
    assert.deepEqual(panGains(0.5), [0.5, 1]);
    const pan = amp.def.params.find((q) => q.id === 'pan');
    assert.deepEqual([pan.format(0), pan.format(-1), pan.format(0.25)], ['Center', '100 % L', '25 % R']);
    // Fine Volume: controller 3, 0..1 in 2 × 16384 steps, multiplied into the gain
    {
        const { fromNorm, nudge } = await import('../src/params.js');
        const fine = amp.def.params[3];
        assert.equal(fine.id, 'fine');
        assert.equal((fine.max - fine.min) / fine.step, 32768);
        assert.equal(amp.values.fine, 1, 'unity by default');
        const tiny = fromNorm(fine, 3 / 32768);
        assert.ok(Math.abs(tiny - 3 / 32768) < 1e-6 && tiny !== fromNorm(fine, 2 / 32768), 'every step is its own value, also via modulation');
        assert.ok(nudge(fine, 0.5, 1) > 0.5, 'the wheel moves it');
        assert.equal(fine.format(0.5), '50.000 % (-6.0 dB)');
        assert.equal(fine.format(0), '0.000 % (−∞ dB)');
        r.setParam(amp.id, 'fine', 0.25);
        assert.deepEqual(k.t, [0.5, 0.5], 'Amplification × Fine Volume');
        r.setParam(amp.id, 'inverse', 1);
        assert.deepEqual(k.t, [-0.5, -0.5]);
        r.setParam(amp.id, 'inverse', 0);
        r.setParam(amp.id, 'fine', 1);
        assert.deepEqual(k.t, [2, 2]);
    }
    {
        const { fromNorm, toNorm } = await import('../src/params.js');
        const multiply = amp.def.params.find((p) => p.id === 'multiply');
        const rounded = [3.49, 3.51].map((v) => fromNorm(multiply, toNorm(multiply, v)));
        assert.deepEqual(rounded, [3, 4], 'Multiply rounds controller input to whole factors');
        assert.deepEqual(rounded.map(multiply.format), ['3 ×', '4 ×']);
    }
    // audio: the AMP output is twice its input (after smoothing settles)
    const ga = graph.nodes.get(amp.inst.node.h);
    const go = graph.nodes.get(osc.inst.node.h);
    render(4);
    assert.equal(ga.silent, true, 'nothing playing: the AMP is skipped');
    assert.deepEqual(k.g, [1, 1], 'and not rendered at all');
    osc.inst.noteOn(1, 69, 1);
    render(100);
    assert.ok(Math.abs(k.g[0] - 2) < 1e-6, 'gain smoothed to its target');
    const i = 64;
    assert.ok(Math.abs(ga.outs[0][0][i] - 2 * go.outs[0][0][i]) < 1e-6, 'AMP doubles the OSC signal');
    osc.inst.allOff();
    r.destroy();
}

// ---- DC BLOCKER: no controllers, removes a DC offset, passes audio ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const dc = await r.addModule('DC BLOCKER', { values: { cutoff: 2 } }); // a briefly existing controller
    assert.equal(dc.def.params.length, 0, 'works out of the box: no controllers');
    assert.ok(!r.modules.get(dc.id).def.acceptsMidi);
    const k = kernel(dc.inst.node);
    assert.ok(Math.abs(k.r - Math.exp((-2 * Math.PI * 20) / 48000)) < 1e-15, 'fixed 20 Hz corner');
    const run = (fn, blocks) => {
        const out = [[new Float32Array(128), new Float32Array(128)]];
        let last = null;
        for (let b = 0; b < blocks; b++) {
            const L = new Float32Array(128).map((_, i) => fn(b * 128 + i));
            k.process([[L, L]], out);
            last = out[0][0].slice();
        }
        return last;
    };
    const dcOut = run(() => 0.5, 375 * 2); // 2 s of constant 0.5
    assert.ok(Math.max(...dcOut.map(Math.abs)) < 1e-4, 'a constant offset decays to zero');
    const tone = run((n) => 0.5 + 0.4 * Math.sin((2 * Math.PI * 440 * n) / 48000), 375 * 2);
    const hi = Math.max(...tone);
    const lo = Math.min(...tone);
    assert.ok(Math.abs(hi - 0.4) < 0.01 && Math.abs(lo + 0.4) < 0.01, `440 Hz passes, centred on zero (${lo}..${hi})`);
    const osc = await r.addModule('OSC');
    assert.ok(r.connect(osc.id, dc.id) && r.connect(dc.id, 0));
    const g = graph.nodes.get(dc.inst.node.h);
    assert.equal(g.passive, false, 'not skipped on silent input: its correction rings out instead of jumping to 0');
    render(4);
    assert.equal(g.silent, false, 'still ringing out the tone fed above');
    render(60);
    assert.equal(g.silent, true, 'nothing playing: silent once settled');
    osc.inst.noteOn(1, 69, 1);
    render(20);
    assert.equal(g.silent, false, 'plays the OSC through');
    assert.deepEqual(r.toJSON().modules.find((m) => m.id === dc.id).values, {}, 'nothing to save');
    osc.inst.allOff();
    r.destroy();
}

// ---- EQ: 16 bands, Q, level ----
{
    const { BANDS, responseDb, peaking, bandCoefficients } = await import('../src/modules/eq.dsp.js');
    const r = await PatchRuntime.create(engine, dsp.destination);
    const eq = await r.addModule('EQ');
    assert.equal(BANDS.length, 16);
    assert.deepEqual(eq.def.params.map((p) => p.id), [...BANDS.map((_, i) => `b${i}`), 'q', 'level'], 'controllers 0..15 are the bands');
    assert.equal(eq.def.params[8].label, '800 Hz');
    assert.equal(eq.def.params[9].label, '1.25 kHz');
    assert.equal(eq.def.params[0].label, 'Low shelf (30 Hz)');
    assert.equal(eq.def.params[15].label, 'High shelf (16 kHz)');
    assert.equal(eq.def.params[0].format(3), '+3.0 dB');
    const k = kernel(eq.inst.node);
    // gain of a steady sine through the kernel (after the glide and the filter settle)
    const gainAt = (f) => {
        const out = [[new Float32Array(128), new Float32Array(128)]];
        let energy = 0, samples = 0;
        for (let b = 0; b < 450; b++) {
            const L = Float32Array.from({ length: 128 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * f * (b * 128 + i)) / 48000));
            k.process([[L, L]], out);
            if (b >= 150) for (const channel of out[0]) for (const value of channel) {
                energy += value * value;
                samples++;
            }
        }
        return 20 * Math.log10(Math.sqrt(energy / samples) / (0.25 / Math.sqrt(2)));
    };
    const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);
    near(gainAt(1000), 0, 0.01, 'flat EQ passes unchanged');
    r.setParam(eq.id, 'b8', 12); // 800 Hz
    near(gainAt(800), 12, 0.1, 'a band boosts its centre by its gain');
    near(gainAt(100), 0, 0.2, 'far away bands are untouched');
    r.setParam(eq.id, 'b8', 0);
    r.setParam(eq.id, 'b4', -12); // 125 Hz
    near(gainAt(125), -12, 0.2, 'cut');
    r.setParam(eq.id, 'level', -6);
    near(gainAt(5000), -6, 0.05, 'level');
    // response used by the panel display agrees with the coefficients
    const gs = new Array(16).fill(0);
    gs[10] = 6;
    near(responseDb(gs, 2.1, 0, 2000), 6, 1e-9, 'response at the band centre');
    near(responseDb(gs, 2.1, -3, 20), -3, 0.01, 'level only far away');
    assert.ok(responseDb(gs, 0.7, 0, 1000) > responseDb(gs, 4, 0, 1000), 'lower Q is wider');
    const c = peaking(1000, 0, 2, 48000);
    near(c[0], 1, 1e-12, '0 dB is the identity'); near(c[1], c[3], 1e-12, '');
    assert.ok(peaking(20000, 6, 2, 44100).every(Number.isFinite), 'top band below Nyquist at 44.1 kHz');
    for (const sr of [22050, 44100, 48000, 96000]) {
        for (const band of [0, 15]) {
            for (const gain of [-12, -6, 6, 12]) {
                const gains = new Array(16).fill(0);
                gains[band] = gain;
                const transition = Math.min(BANDS[band], 0.45 * sr);
                near(responseDb(gains, 2.1, 0, transition, sr), gain / 2, 1e-6, 'shelf midpoint is half gain in dB');
                near(responseDb(gains, 2.1, 0, 0, sr), band === 0 ? gain : 0, 1e-6, 'shelf DC gain');
                near(responseDb(gains, 2.1, 0, sr / 2, sr), band === 15 ? gain : 0, 1e-6, 'shelf Nyquist gain');
                assert.deepEqual(bandCoefficients(band, gain, 0.5, sr), bandCoefficients(band, gain, 8, sr), 'shelf slope ignores bell Q');
                let previous = band === 0 ? 1 : 0;
                for (let i = 0; i <= 256; i++) {
                    const f = sr / 2 * (i / 256) ** 3;
                    const db = responseDb(gains, 8, 0, f, sr);
                    const fraction = db / gain;
                    assert.ok(Number.isFinite(db) && fraction >= -1e-6 && fraction <= 1 + 1e-6, 'smooth shelf has no overshoot');
                    assert.ok(band === 0 ? fraction <= previous + 1e-6 : fraction >= previous - 1e-6, 'shelf is monotonic');
                    previous = fraction;
                }
            }
            const identity = bandCoefficients(band, 0, 2.1, sr);
            near(identity[0], 1, 1e-12, 'flat shelf is identity');
            near(identity[1], identity[3], 1e-12, '');
            near(identity[2], identity[4], 1e-12, '');
        }
    }
    r.setParam(eq.id, 'b4', 0);
    r.setParam(eq.id, 'level', 0);
    for (const [band, frequencies] of [[0, [10, 30, 200]], [15, [1000, 16000, 22000]]]) {
        for (const gain of [-12, 12]) {
            r.setParam(eq.id, `b${band}`, gain);
            const gains = new Array(16).fill(0);
            gains[band] = gain;
            for (const f of frequencies) near(gainAt(f), responseDb(gains, 2.1, 0, f), 0.1, 'shelf audio agrees with response graph');
        }
        r.setParam(eq.id, `b${band}`, 0);
    }
    // cable OSC -> EQ -> Output plays
    const osc = await r.addModule('OSC');
    assert.ok(r.connect(osc.id, eq.id) && r.connect(eq.id, 0));
    osc.inst.noteOn(1, 69, 1);
    render(10);
    assert.equal(graph.nodes.get(eq.inst.node.h).silent, false);
    osc.inst.allOff();
    r.destroy();
}

// ---- LFO modulation (applied by the engine graph on the audio thread) ----
// Modulator kernels are stubbed to output a fixed value: set(lfo, x) renders one block with it.
const hold = (e, x) => { const k = kernel(e.inst.node); k.process = () => false; k.value = x; };
const set = (e, x) => { hold(e, x); render(1); };
{
    const { lfoRateHz, syncedPeriod } = await import('../src/modules/lfo.js');
    const r = await PatchRuntime.create(engine, dsp.destination);
    const osc = await r.addModule('OSC');
    const flt = await r.addModule('FILTER');
    const lfo = await r.addModule('LFO');
    const ko = kernel(osc.inst.node);
    const kf = kernel(flt.inst.node);
    const shown = []; // engine.onDrive (panel display, throttled autosave)
    engine.onDrive = (e, id, v) => shown.push([e.id, id, v]);

    assert.ok(r.connect(lfo.id, osc.id), 'LFO may connect to a module without audio input');
    assert.ok(r.connect(osc.id, lfo.id), 'sound may go into an LFO (tremolo)');
    assert.deepEqual(r.signals(lfo, osc), { audio: false, midi: false, mod: true }, 'its cable back stays control: audio would loop');
    r.disconnect(r.cables.find((c) => c.from === osc.id && c.to === lfo.id));
    assert.equal(lfo.inst.params().find((p) => p.id === 'outController').max, 12, 'Out Controller range follows the target (13 OSC controllers)');
    assert.equal(getModule('LFO').params.find((p) => p.id === 'outController').max, 127, 'unconnected Out Controller spans 0..127');
    assert.match(lfo.inst.params().find((p) => p.id === 'outController').format(10), /Gain/);

    r.setParam(lfo.id, 'outController', 10); // OSC gain 0..1
    r.setParam(lfo.id, 'outMin', 20);
    r.setParam(lfo.id, 'outMax', 60);
    set(lfo, 0.5);
    assert.equal(ko.p.gain, 0.4, '50% between 20% and 60% of 0..1, applied in the kernel');
    assert.equal(osc.values.gain, 0.4, 'the reported value becomes the real controller value');
    assert.deepEqual(shown.at(-1), [osc.id, 'gain', 0.4]);
    assert.equal(r.toJSON().modules.find((m) => m.id === osc.id).values.gain, 0.4, 'and is saved');
    const n = shown.length;
    set(lfo, 0.5);
    assert.equal(shown.length, n, 'unchanged values are not reported again');

    // a hand change of a modulated controller is overridden again on the next block
    r.setParam(osc.id, 'gain', 0.9);
    assert.equal(ko.p.gain, 0.9);
    render(1);
    assert.equal(ko.p.gain, 0.4, 'modulation re-applied');
    assert.equal(osc.values.gain, 0.4);

    // amplitude scales the swing around the centre, then Out Min/Max trim it
    r.setParam(lfo.id, 'amp', 50);
    set(lfo, 1);
    assert.ok(Math.abs(ko.p.gain - 0.5) < 1e-9, 'top of a 50% wave = 75% of the 20..60 range');
    set(lfo, 0);
    assert.ok(Math.abs(ko.p.gain - 0.3) < 1e-9, 'bottom of a 50% wave = 25% of the 20..60 range');
    r.setParam(lfo.id, 'amp', 0);
    set(lfo, 1);
    assert.ok(Math.abs(ko.p.gain - 0.4) < 1e-9, '0% amplitude holds the middle');
    r.setParam(lfo.id, 'amp', 100);

    // stepped controller: normalized modulation spans all thirteen waveform choices
    r.setParam(lfo.id, 'outController', 1); // waveform 0..12
    r.setParam(lfo.id, 'outMin', 0);
    r.setParam(lfo.id, 'outMax', 100);
    set(lfo, 0.7);
    assert.ok(Math.abs(ko.p.gain - 0.4) < 1e-9, 'the previous controller keeps its last driven value');
    assert.ok(Math.abs(osc.values.gain - 0.4) < 1e-9);
    assert.equal(ko.p.wave, 8, '70% of 0..12 selects step 8');
    set(lfo, 11 / 12);
    assert.equal(ko.p.wave, 11, 'modulation can select Sine (split inwards/outwards)');
    set(lfo, 1);
    assert.equal(ko.p.wave, 12, 'modulation can select Sine (Tilt Deform)');

    // log controller (filter cutoff 20..20000): 50% is the geometric middle
    assert.ok(r.connect(lfo.id, flt.id));
    r.setParam(lfo.id, 'outController', 2);
    set(lfo, 0.5);
    const fp = flt.def.params[2];
    assert.ok(Math.abs(kf.p.cutoff - Math.sqrt(fp.min * fp.max)) < 1e-6, `log mapping (${kf.p.cutoff})`);

    // disconnecting keeps the last value
    assert.equal(flt.values.cutoff, kf.p.cutoff, 'the driven cutoff is the real value');
    const lastCutoff = kf.p.cutoff;
    r.disconnect(r.cables.find((c) => c.to === flt.id));
    set(lfo, 0.9);
    assert.equal(kf.p.cutoff, lastCutoff, 'disconnected: the graph no longer drives it');
    assert.equal(flt.values.cutoff, lastCutoff, 'and it keeps its last value');
    const wave = osc.values.wave;
    r.removeModule(lfo.id);
    assert.equal(osc.values.wave, wave, 'deleting the LFO keeps the values it set');
    assert.equal(ko.p.wave, wave);

    // BPM sync from this patch's Output
    assert.equal(lfoRateHz(3, 0, 120), 3, 'Hz unit');
    assert.equal(syncedPeriod(0.26), 4);
    assert.equal(lfoRateHz(0.25, 1, 120), 0.5, '4 quarters at 120 BPM = 2 s');
    assert.equal(lfoRateHz(1, 3, 120), 8, '1 sixteenth at 120 BPM');
    const lfo2 = await r.addModule('LFO', { values: { unit: 1, freq: 1 } });
    r.setParam(0, 'bpm', 90);
    assert.equal(kernel(lfo2.inst.node).rate, 1.5, 'Output BPM change re-syncs LFOs');

    // a real LFO sweeps the controller over time
    const lfo3 = await r.addModule('LFO', { values: { freq: 50, outController: 10 } });
    r.connect(lfo3.id, osc.id);
    const seen = new Set();
    for (let i = 0; i < 20; i++) { render(1); seen.add(ko.p.gain); }
    assert.ok(seen.size > 5, 'running LFO modulates every block');
    assert.equal(osc.values.gain, ko.p.gain, 'the controller follows it');
    engine.onDrive = null;
    r.destroy();
}

// ---- MULTIMIDI / MODMIDI ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const capture = (e) => { const log = []; e.inst.node.port.postMessage = (m) => log.push(m); return log; };
    const flush = () => new Promise((res) => setTimeout(res)); // OSC batches noteMod per microtask
    const osc = await r.addModule('OSC');
    const mmA = await r.addModule('MULTIMIDI', { values: { transpose: 12, finetune: 0.5 } });
    const mmB = await r.addModule('MULTIMIDI', { values: { transpose: -12 } });
    const flt = await r.addModule('FILTER');
    const log = capture(osc);
    assert.equal(r.connect(mmA.id, flt.id), false, 'MIDI cable needs a MIDI module');
    assert.equal(r.connect(osc.id, mmA.id), false, 'MULTIMIDI has no audio input');
    assert.ok(r.connect(mmA.id, osc.id)); assert.ok(r.connect(mmB.id, osc.id), 'parallel');
    assert.equal(mmA.inst.node, null, 'no audio output');
    assert.equal(mmA.inst.ctl.out.size, 0, 'no audio connection');

    // float pitch: transpose + finetune are added to the note number
    mmA.inst.noteOn(1001, 60, 0.5); mmB.inst.noteOn(1001, 60, 0.5);
    const ons = log.filter((m) => m.type === 'noteOn');
    assert.equal(ons.length, 2);
    assert.notEqual(ons[0].id, ons[1].id, 'parallel copies are separate notes');
    assert.equal(ons[0].pitch, 72.5); assert.equal(ons[0].velocity, 0.5);
    assert.equal(ons[1].pitch, 48);

    assert.equal(ons[0].phase, 0, 'no Random Phase: the incoming phase (0) is passed on');

    // Random Phase: a per-note random offset of up to amount × cycle, added to the incoming phase
    {
        const pr = await PatchRuntime.create(engine, dsp.destination);
        const mm = await pr.addModule('MULTIMIDI', { values: { randomPhase: 0.5 } });
        const o = await pr.addModule('OSC');
        const ol = capture(o);
        pr.connect(mm.id, o.id);
        assert.deepEqual(mm.def.params.map((p) => p.id), ['routeMode', 'transpose', 'finetune', 'overtone', 'drift', 'driftFreq', 'velSense', 'velocity', 'velDrift', 'velDriftFreq', 'phase', 'randomPhase', 'randomDelay'], 'routing, pitch, velocity, then phase/timing');
        const def = mm.def.params.find((p) => p.id === 'randomPhase');
        assert.deepEqual([def.id, def.label, def.min, def.max, def.default], ['randomPhase', 'Random Phase', 0, 1, 0]);
        assert.equal(def.format(0.25), '25 %');
        const phases = [];
        for (let n = 0; n < 200; n++) mm.inst.noteOn(5000 + n, 60, 1, 0.2);
        for (const m of ol) if (m.type === 'noteOn') phases.push(m.phase);
        assert.equal(phases.length, 200);
        assert.ok(phases.every((p) => p >= 0.2 && p < 0.7 + 1e-9), 'incoming 0.2 + up to 50 %');
        assert.ok(new Set(phases.map((p) => p.toFixed(6))).size > 150, 'every note its own phase');
        pr.setParam(mm.id, 'randomPhase', 1);
        ol.length = 0;
        for (let n = 0; n < 200; n++) mm.inst.noteOn(6000 + n, 60, 1, 0.9);
        const wide = ol.filter((m) => m.type === 'noteOn').map((m) => m.phase);
        assert.ok(wide.every((p) => p >= 0 && p < 1), 'wrapped into [0, 1)');
        assert.ok(wide.some((p) => p < 0.5) && wide.some((p) => p > 0.95), 'anywhere in the cycle');
        pr.setParam(mm.id, 'randomPhase', 0);
        ol.length = 0;
        mm.inst.noteOn(7000, 60, 1, 0.3);
        assert.equal(ol.find((m) => m.type === 'noteOn').phase, 0.3, 'amount 0: passed through');
        // through a Patch module and a chained MULTIMIDI the phase reaches the inner OSC
        const p = await pr.addModule('PATCH');
        const io = await p.inst.patch.addModule('OSC');
        const il = capture(io);
        p.inst.noteOn(8000, 60, 1, 0.4);
        assert.equal(il.find((m) => m.type === 'noteOn').phase, 0.4, 'Patch forwards the phase');
        // only the Input Module gets the notes: an uncabled LFO inside does not restart its phase
        const innerLfo = await p.inst.patch.addModule('LFO');
        const lfoLog = capture(innerLfo);
        p.inst.noteOn(8001, 60, 1, 0);
        assert.ok(!lfoLog.some((m) => m.type === 'noteOn'), 'LFO without a MIDI cable gets no notes');
        const mm2 = await pr.addModule('MULTIMIDI');
        pr.connect(mm2.id, mm.id);
        ol.length = 0;
        mm2.inst.noteOn(9000, 60, 1, 0.65);
        assert.equal(ol.find((m) => m.type === 'noteOn').phase, 0.65, 'chained MULTIMIDIs pass it on');
        // Phase: the start phase every note gets, Random Phase on top, wrapped
        const phaseDef = mm.def.params.find((p) => p.id === 'phase');
        assert.deepEqual([phaseDef.id, phaseDef.label, phaseDef.min, phaseDef.max, phaseDef.default], ['phase', 'Phase', 0, 1, 0]);
        assert.equal(mm.def.params.indexOf(phaseDef) + 1, mm.def.params.findIndex((p) => p.id === 'randomPhase'), 'Random Phase right after Phase');
        assert.equal(phaseDef.format(0.25), '25 % (90°)');
        pr.setParam(mm.id, 'phase', 0.25);
        ol.length = 0;
        mm.inst.noteOn(9100, 60, 1, 0);
        assert.equal(ol.find((m) => m.type === 'noteOn').phase, 0.25, 'Phase sent');
        ol.length = 0;
        mm.inst.noteOn(9101, 60, 1, 0.9);
        assert.ok(Math.abs(ol.find((m) => m.type === 'noteOn').phase - 0.15) < 1e-9, 'added to the incoming phase, wrapped');
        pr.setParam(mm.id, 'randomPhase', 0.5);
        ol.length = 0;
        for (let n = 0; n < 100; n++) mm.inst.noteOn(9200 + n, 60, 1, 0);
        const offs = ol.filter((m) => m.type === 'noteOn').map((m) => m.phase);
        assert.ok(offs.every((ph) => ph >= 0.25 && ph < 0.75 + 1e-9), 'random offset on top of Phase');
        // MULTIMIDI -> LFO: the note's phase reaches the LFO
        const lfo = await pr.addModule('LFO');
        const ll = capture(lfo);
        pr.connect(mm2.id, lfo.id);
        ll.length = 0;
        mm2.inst.noteOn(9400, 60, 1, 0);
        assert.equal(ll.find((m) => m.type === 'noteOn')?.phase, 0, 'LFO receives the phase');
        pr.setParam(mm2.id, 'phase', 0.5);
        mm2.inst.noteOn(9401, 60, 1, 0);
        assert.equal(ll.filter((m) => m.type === 'noteOn').at(-1).phase, 0.5, 'LFO receives the MULTIMIDI Phase');
        // MULTIMIDI -> ENVELOPE: the curve starts at the note's phase
        const env = await pr.addModule('ENVELOPE');
        const el = capture(env);
        pr.connect(mm2.id, env.id);
        pr.setParam(mm2.id, 'phase', 0.3);
        mm2.inst.noteOn(9402, 60, 1, 0);
        assert.ok(Math.abs(el.find((m) => m.type === 'noteOn')?.phase - 0.3) < 1e-9, 'ENVELOPE receives the MULTIMIDI Phase');
        pr.destroy();
    }

    // per-note drift: every note gets its own random offset
    r.setParam(mmA.id, 'drift', 1); r.setParam(mmA.id, 'velDrift', 0.5);
    mmA.inst.noteOn(1002, 64, 1);
    dsp.receive({ time: 0 }); // audio clock ticks (graph reports while a MULTIMIDI exists)
    dsp.receive({ time: 0.25 });
    await flush();
    const mods = log.filter((m) => m.type === 'noteMod').flatMap((m) => m.notes);
    const latest = new Map(mods.map(([id, p, v]) => [id, [p, v]]));
    const [a, b] = [latest.get(ons[0].id), latest.get(log.filter((m) => m.type === 'noteOn').at(-1).id)];
    assert.ok(a && b, 'both notes of mmA are modulated');
    assert.ok(Math.abs(a[0] - 72.5) <= 1 && Math.abs(b[0] - 76.5) <= 1, 'drift within ±1 semitone');
    assert.notEqual((a[0] - 72.5).toFixed(6), (b[0] - 76.5).toFixed(6), 'notes drift independently');
    assert.ok(a[1] >= 0.25 && a[1] <= 0.5 && b[1] >= 0.5 && b[1] <= 1, 'velocity drift lowers up to 50 %');
    assert.equal(log.filter((m) => m.type === 'noteMod').length, 1, 'updates are batched into one message');
    assert.ok(!latest.has(ons[1].id), 'mmB without drift sends no updates');

    // drift moves smoothly: a 5 ms tick at 20 Hz never jumps
    {
        const { Drifter } = await import('../src/modules/multimidi.js');
        const d = new Drifter(true);
        let max = 0;
        for (let i = 0; i < 2000; i++) { const before = d.value; d.step(0.005, 20); max = Math.max(max, Math.abs(d.value - before)); }
        assert.ok(max <= 2 * (Math.PI / 2) * 20 * 0.005 + 1e-9, `max step ${max}`);
        const h = new Drifter(false);
        const held = h.value;
        h.step(1, 0);
        assert.equal(h.value, held, 'rate 0 holds');
    }

    // chain: mmC -> mmA -> osc: the offsets add up, upstream changes pass through as noteMod
    const mmC = await r.addModule('MULTIMIDI', { values: { transpose: 7 } });
    r.setParam(mmA.id, 'drift', 0); r.setParam(mmA.id, 'velDrift', 0);
    assert.ok(r.connect(mmC.id, mmA.id));
    assert.equal(r.connect(mmA.id, mmC.id), false, 'MIDI loop rejected');
    mmC.inst.noteOn(1003, 60, 1);
    const chained = log.filter((m) => m.type === 'noteOn').at(-1);
    assert.equal(chained.pitch, 60 + 7 + 12.5);
    r.setParam(mmC.id, 'transpose', 5);
    dsp.receive({ time: 0.3 });
    await flush();
    assert.deepEqual(log.at(-1).notes.find(([id]) => id === chained.id), [chained.id, 60 + 5 + 12.5, 1]);
    mmC.inst.noteOff(1003);
    assert.deepEqual(log.at(-1), { type: 'noteOff', id: chained.id });

    // Velocity scales the outgoing velocity (default 100 % = unchanged)
    r.setParam(mmC.id, 'velocity', 0.5);
    mmC.inst.noteOn(1004, 60, 0.8);
    const quiet = log.filter((m) => m.type === 'noteOn').at(-1);
    assert.ok(Math.abs(quiet.velocity - 0.4) < 1e-9, `velocity 50 % halves it (${quiet.velocity})`);
    r.setParam(mmC.id, 'velocity', 0);
    dsp.receive({ time: 0.35 });
    await flush();
    assert.deepEqual(log.at(-1).notes.find(([id]) => id === quiet.id), [quiet.id, 60 + 5 + 12.5, 0], 'held notes follow it');
    r.setParam(mmC.id, 'velocity', 1);
    mmC.inst.noteOff(1004);

    // Velocity Sense Off: every note gets exactly the Velocity value, however hard it was played
    {
        const vs = mmC.def.params.find((p) => p.id === 'velSense');
        assert.deepEqual([vs.default, vs.options], [1, ['Off (fixed)', 'On']], 'default On = the old behaviour');
        assert.equal(mmC.def.params[mmC.def.params.indexOf(vs) + 1].id, 'velocity', 'Velocity Sense next to Velocity');
        r.setParam(mmC.id, 'velSense', 0);
        r.setParam(mmC.id, 'velocity', 0.7);
        for (const [id, vel] of [[1005, 0.1], [1006, 1]]) {
            mmC.inst.noteOn(id, 60, vel);
            const on = log.filter((m) => m.type === 'noteOn').at(-1);
            assert.ok(Math.abs(on.velocity - 0.7) < 1e-9, `fixed velocity (${vel} -> ${on.velocity})`);
            mmC.inst.noteOff(id);
        }
        r.setParam(mmC.id, 'velSense', 1);
        mmC.inst.noteOn(1007, 60, 0.5);
        assert.ok(Math.abs(log.filter((m) => m.type === 'noteOn').at(-1).velocity - 0.35) < 1e-9, 'On: played velocity × Velocity');
        mmC.inst.noteOff(1007);
        r.setParam(mmC.id, 'velocity', 1);
    }

    // Overtone n = (n + 1) × the fundamental frequency, i.e. +12·log2(n + 1) semitones
    {
        const { overtoneSemitones } = await import('../src/modules/multimidi.js');
        const ot = mmC.def.params.find((p) => p.id === 'overtone');
        assert.deepEqual([ot.min, ot.max, ot.default, ot.step], [0, 128, 0, 1]);
        assert.equal(mmC.def.params.indexOf(ot), 3, 'with the pitch controllers');
        assert.equal(ot.format(0), 'Fundamental');
        assert.equal(ot.format(2), '2 (×3, +19.02 st)');
        assert.equal(overtoneSemitones(1), 12);
        assert.equal(overtoneSemitones(3), 24);
        assert.ok(Math.abs(overtoneSemitones(128) - 12 * Math.log2(129)) < 1e-12);
        assert.equal(overtoneSemitones(999), overtoneSemitones(128), 'clamped to 128');
        assert.equal(overtoneSemitones(1.4), 12, 'modulated values snap to whole overtones');
        const hzOf = (p) => 440 * 2 ** ((p - 69) / 12);
        r.setParam(mmC.id, 'overtone', 2);
        mmC.inst.noteOn(1005, 60, 1);
        const ov = log.filter((m) => m.type === 'noteOn').at(-1);
        assert.ok(Math.abs(hzOf(ov.pitch) / hzOf(60 + 5 + 12.5) - 3) < 1e-9, 'overtone 2 = 3 × frequency');
        r.setParam(mmC.id, 'overtone', 1);
        dsp.receive({ time: 0.4 });
        await flush();
        const held = log.at(-1).notes.find(([id]) => id === ov.id);
        assert.ok(Math.abs(held[1] - (60 + 5 + 12.5 + 12)) < 1e-9, 'held notes follow: overtone 1 = one octave');
        r.setParam(mmC.id, 'overtone', 0);
        mmC.inst.noteOff(1005);
    }

    // Route Mode: Sent to All / Round Robin / Random / Random (no repeat); off follows the note's route
    {
        const { ROUTE_MODES, routeTargets } = await import('../src/modules/multimidi.js');
        const rm = mmC.def.params.find((p) => p.id === 'routeMode');
        assert.deepEqual([rm.min, rm.max, rm.default, rm.step], [0, 3, 0, 1]);
        assert.deepEqual(rm.options, ['Sent to All', 'Round Robin', 'Random', 'Random (no repeat)']);
        assert.equal(rm.options, ROUTE_MODES);
        assert.equal(mmC.def.params.indexOf(rm), 0, 'routing first');

        const pr = await PatchRuntime.create(engine, dsp.destination);
        const mm = await pr.addModule('MULTIMIDI');
        const oscs = [await pr.addModule('OSC'), await pr.addModule('OSC'), await pr.addModule('OSC')];
        const logs = oscs.map(capture);
        for (const o of oscs) assert.ok(pr.connect(mm.id, o.id));
        const hits = () => logs.map((l) => l.filter((m) => m.type === 'noteOn').length);
        const play = (n, base) => { for (let i = 0; i < n; i++) { mm.inst.noteOn(base + i, 60, 1); mm.inst.noteOff(base + i); } };
        const order = (n, base) => {
            const seq = [];
            for (let i = 0; i < n; i++) {
                const before = hits();
                play(1, base + i);
                const after = hits();
                const got = after.map((c, k) => c - before[k]);
                assert.equal(got.reduce((a, b) => a + b), 1, 'one cable per note');
                seq.push(got.indexOf(1));
            }
            return seq;
        };

        play(2, 20000);
        assert.deepEqual(hits(), [2, 2, 2], 'Sent to All (default): every cable');

        pr.setParam(mm.id, 'routeMode', 1);
        assert.deepEqual(order(7, 20100), [0, 1, 2, 0, 1, 2, 0], 'Round Robin: cable order, cyclic');
        // the note off goes to the cable its note on took
        const before = logs.map((l) => l.length);
        mm.inst.noteOn(20200, 60, 1);
        const k = logs.findIndex((l, i) => l.length > before[i]);
        assert.equal(k, 1);
        mm.inst.noteOff(20200);
        assert.deepEqual(logs.map((l, i) => l.slice(before[i]).map((m) => m.type)), [[], ['noteOn', 'noteOff'], []]);

        pr.setParam(mm.id, 'routeMode', 2);
        const random = order(300, 20300);
        assert.ok([0, 1, 2].every((i) => random.filter((x) => x === i).length > 60), 'Random: all cables');
        assert.ok(random.some((x, i) => i && x === random[i - 1]), 'Random may repeat');

        pr.setParam(mm.id, 'routeMode', 3);
        const noRepeat = order(300, 20700);
        assert.ok(noRepeat.every((x, i) => !i || x !== noRepeat[i - 1]), 'Random (no repeat): never the same twice in a row');
        assert.ok([0, 1, 2].every((i) => noRepeat.filter((x) => x === i).length > 60), 'still all cables');

        // one cable left: every mode uses it; no cables: nothing
        const [a, b] = [{}, {}];
        for (const mode of [0, 1, 2, 3]) {
            assert.deepEqual(routeTargets(mode, [a], a), [a]);
            assert.deepEqual(routeTargets(mode, [], null), []);
            assert.equal(routeTargets(mode, [a, b], null, () => 0.99).length, mode ? 1 : 2);
        }
        assert.deepEqual(routeTargets(1, [a, b], {}), [a], 'Round Robin restarts when the last cable is gone');
        assert.deepEqual(routeTargets(3, [a, b], a, () => 0), [b]);
        pr.destroy();
    }

    // disconnecting a MIDI cable releases the notes that went through it
    const before = log.length;
    r.disconnect(r.cables.find((c) => c.from === mmB.id));
    assert.deepEqual(log.slice(before), [{ type: 'noteOff', id: ons[1].id }]);
    r.removeModule(mmA.id);
    assert.ok(log.some((m) => m.type === 'noteOff' && m.id === ons[0].id), 'deleting a MULTIMIDI releases its notes');

    // patch: notes go to the Input Module only; off/mod follow the noteOn
    const pm = await r.addModule('PATCH');
    const ip = pm.inst.patch;
    const iosc = await ip.addModule('OSC');
    const imm = await ip.addModule('MULTIMIDI', { values: { finetune: 0.25 } });
    const ilog = capture(iosc);
    pm.inst.noteOn(50, 60, 1);
    assert.deepEqual(ilog.at(-1), { type: 'noteOn', id: 50, pitch: 60, velocity: 1, phase: 0 });
    ip.connect(imm.id, iosc.id);
    r.setParam(pm.id, 'inputModule', imm.id);
    pm.inst.noteOff(50);
    assert.deepEqual(ilog.at(-1), { type: 'noteOff', id: 50 }, 'off reaches the module that got the note, despite the new cable');
    pm.inst.noteOn(51, 61.5, 0.7);
    const viaMM = ilog.filter((m) => m.type === 'noteOn');
    assert.equal(viaMM.length, 2, 'cabled inner OSC is played once, through its MULTIMIDI');
    assert.equal(viaMM.at(-1).pitch, 61.75);
    pm.inst.noteMod(51, 62, 0.7);
    await flush();
    assert.deepEqual(ilog.at(-1).notes, [[viaMM.at(-1).id, 62.25, 0.7]], 'outer noteMod passes through inner MULTIMIDI');
}

// ---- Patch Instances (round robin) ----
{
    const { instanceSalt } = await import('../src/patch.js');
    const r = await PatchRuntime.create(engine, dsp.destination);
    const pm = await r.addModule('PATCH');
    const ip = pm.inst.patch;
    const osc = await ip.addModule('OSC', { values: { polyphony: 1 } });
    const flt = await ip.addModule('FILTER');
    assert.ok(ip.connect(osc.id, flt.id) && ip.connect(flt.id, 0));
    const fmt = (v) => pm.inst.params().find((p) => p.id === 'instances').format(v);

    // Input Module is the Output (audio): instances stay off
    r.setParam(pm.id, 'inputModule', 0);
    r.setParam(pm.id, 'instances', 4);
    await pm.inst.sync();
    assert.equal(pm.inst.clones.length, 0, 'no copies while Input Module takes audio');
    assert.match(fmt(4), /off/);

    // Input Module = the OSC (audio modulation input): 4 instances, round robin
    r.setParam(pm.id, 'inputModule', osc.id);
    await pm.inst.sync();
    assert.equal(pm.inst.clones.length, 3);
    assert.match(fmt(4), /round robin/);
    const all = [ip, ...pm.inst.clones];
    assert.ok(pm.inst.clones.every((c) => c.modules.get(osc.id).values.polyphony === 1 && c.cables.length === 2), 'copies mirror modules, values and cables');
    assert.ok(pm.inst.clones.every((c) => c.modules.get(0).inst.input.out.has(pm.inst.node)), 'every copy plays into the patch output');

    const logs = all.map((rt) => { const l = []; rt.modules.get(osc.id).inst.node.port.postMessage = (m) => l.push(m); return l; });
    const ons = () => logs.map((l) => l.filter((m) => m.type === 'noteOn').map((m) => m.id));
    for (let i = 1; i <= 4; i++) pm.inst.noteOn(i, 60 + i, 1);
    assert.deepEqual(ons(), [[1], [2], [3], [4]], 'one note per instance');
    pm.inst.noteOff(2);
    pm.inst.noteOn(5, 70, 1);
    assert.deepEqual(ons()[1], [2, 5], 'a free instance is preferred');
    pm.inst.noteOn(6, 70, 1);
    assert.deepEqual(ons()[2], [3, 6], 'all busy: plain round robin');
    pm.inst.noteMod(6, 70.5, 1);
    pm.inst.noteOff(6);
    assert.deepEqual(logs[2].at(-1), { type: 'noteOff', id: 6 }, 'off goes to the instance that got the note');
    assert.ok(!logs[0].concat(logs[1], logs[3]).some((m) => m.id === 6));

    // live notes on a module inside join the round robin; a held one keeps its instance
    for (const id of [1, 3, 4, 5]) pm.inst.noteOff(id);
    logs.forEach((l) => { l.length = 0; });
    const live = pm.inst.liveTarget([osc.id]);
    live.noteOn(10, 60, 1);
    assert.deepEqual(ons(), [[], [], [], [10]], 'a live note goes to a free instance, in turn');
    for (let i = 11; i <= 13; i++) pm.inst.noteOn(i, 60, 1);
    assert.deepEqual(ons(), [[11], [12], [13], [10]], 'clip notes skip the instance of the held key');
    pm.inst.noteOn(14, 60, 1);
    pm.inst.noteOn(15, 60, 1);
    assert.deepEqual(ons(), [[11, 14], [12, 15], [13], [10]], 'all busy: the held key is not stolen');
    live.noteOff(10);
    assert.deepEqual(logs[3].at(-1), { type: 'noteOff', id: 10 });
    [11, 12, 13, 14, 15].forEach((id) => pm.inst.noteOff(id));
    assert.ok(pm.inst.liveTarget([]), 'live notes on the Patch itself join too');

    // editing instance 1 updates the copies: values in place, structure by rebuilding
    const before = pm.inst.clones[0];
    r.setParam(pm.id, 'instances', 4);
    ip.setParam(flt.id, 'cutoff', 500);
    await pm.inst.sync();
    assert.equal(pm.inst.clones[0], before, 'value change keeps the copies');
    assert.ok(pm.inst.clones.every((c) => c.modules.get(flt.id).values.cutoff === 500));
    await ip.addModule('REVERB', { values: { seed: 7 } });
    await pm.inst.sync();
    assert.ok(before.dead && pm.inst.clones.every((c) => c.modules.size === 4), 'structure change rebuilds the copies');

    // unique random numbers: every instance has its own salt and the REVERB seed differs per instance
    assert.deepEqual([ip, ...pm.inst.clones].map((c) => c.salt), [0, 1, 2, 3]);
    const seeds = [];
    for (const rt of [ip, ...pm.inst.clones]) {
        const rv = [...rt.modules.values()].find((e) => e.def.type === 'REVERB');
        rt.setParam(rv.id, 'seed', 7);
        seeds.push(kernel(rv.inst.node).p.seed); // the kernel mixes the instance salt in
    }
    assert.equal(new Set(seeds).size, 4, `reverb seeds unique per instance (${seeds})`);
    assert.equal(seeds[0], 7, 'instance 1 keeps the plain seed');

    // salts stay unique for nested patches with instances
    const salts = new Set();
    for (let a = 0; a < 16; a++) for (let b = 0; b < 16; b++) salts.add(instanceSalt(instanceSalt(0, a), b));
    assert.equal(salts.size, 256);

    // fewer instances / audio input again / deleting the patch drops the copies
    r.setParam(pm.id, 'instances', 2);
    await pm.inst.sync();
    assert.equal(pm.inst.clones.length, 1);
    r.setParam(pm.id, 'inputModule', 0);
    await pm.inst.sync();
    assert.equal(pm.inst.clones.length, 0);
    r.setParam(pm.id, 'inputModule', osc.id);
    await pm.inst.sync();
    const last = pm.inst.clones[0];
    r.removeModule(pm.id);
    assert.ok(last.dead);
    assert.deepEqual(r.toJSON().modules.map((m) => m.type), ['OUT'], 'copies are never saved');
}

// ---- One multiple-instance PATCH per nesting path ----
{
    const { dsp: audio, graph: g } = dspTestHost();
    const r = await PatchRuntime.create({ ctx, dsp: audio }, audio.destination);
    const outer = await r.addModule('PATCH');
    const middle = await outer.inst.patch.addModule('PATCH');
    const inner = await middle.inst.patch.addModule('PATCH');
    await inner.inst.patch.addModule('OSC');
    const instances = (e) => paramsOf(e).find((p) => p.id === 'instances');
    const outerSlider = instances(outer);
    const innerSlider = instances(inner);
    outer.inst.patch.setState(middle.id, { maps: [{ key: 'map1', module: inner.id, param: 'instances' }] });
    const mappedSlider = paramsOf(middle).find((p) => p.id === 'map1');

    middle.inst.patch.setParam(inner.id, 'instances', 3);
    await inner.inst.sync();
    assert.equal(inner.inst.clones.length, 2, 'single-instance folders allow deep polyphony');
    assert.equal(outerSlider.max, 1, 'existing slider descriptors follow descendant changes');
    assert.equal(outerSlider.disabled, true);
    assert.match(outerSlider.format(1), /nested PATCH/);
    assert.throws(() => r.setParam(outer.id, 'instances', 2), /nested PATCH/);
    assert.equal(outer.values.instances, 1, 'rejected edits do not change saved values');
    assert.throws(() => r.drive(outer, 'instances', 2), /nested PATCH/);
    assert.equal(outer.values.instances, 1, 'automation cannot bypass the restriction');

    const sibling = await outer.inst.patch.addModule('PATCH');
    await sibling.inst.patch.addModule('OSC');
    outer.inst.patch.setParam(sibling.id, 'instances', 2);
    await sibling.inst.sync();
    assert.equal(sibling.inst.clones.length, 1, 'siblings can each have multiple instances');
    const copy = await outer.inst.patch.duplicate(middle.id);
    await copy.inst.patch.modules.get(inner.id).inst.sync();
    assert.equal(copy.inst.patch.modules.get(inner.id).values.instances, 3, 'valid duplication preserves nested polyphony');
    outer.inst.patch.removeModule(copy.id);

    middle.inst.patch.setParam(inner.id, 'instances', 1);
    outer.inst.patch.setParam(sibling.id, 'instances', 1);
    await Promise.all([inner.inst.sync(), sibling.inst.sync()]);
    assert.equal(outerSlider.disabled, false);
    assert.equal(outerSlider.max, 16, 'reducing descendants to one unlocks the parent');
    const outerOsc = await outer.inst.patch.addModule('OSC');
    r.setParam(outer.id, 'inputModule', outerOsc.id);
    r.setParam(outer.id, 'instances', 2);
    await outer.inst.sync();
    assert.equal(outer.inst.clones.length, 1);
    assert.equal(innerSlider.max, 1);
    assert.equal(mappedSlider.max, 1, 'mapped Instances controllers follow the nesting limit');
    assert.equal(mappedSlider.disabled, true);
    assert.match(innerSlider.format(1), /parent PATCH/);
    assert.throws(() => middle.inst.patch.setParam(inner.id, 'instances', 2), /parent PATCH/);
    assert.throws(() => middle.inst.patch.drive(inner, 'instances', 2, true), /parent PATCH/);
    assert.throws(() => outer.inst.patch.setParam(middle.id, 'map1', 2), /parent PATCH/);
    assert.throws(() => outer.inst.patch.drive(middle, 'map1', 2), /parent PATCH/);
    assert.equal(middle.values.map1, 1, 'rejected mapped edits leave the alias unchanged');
    assert.equal(inner.values.instances, 1);
    const clonedMiddle = outer.inst.clones[0].modules.get(middle.id);
    const clonedInner = clonedMiddle.inst.patch.modules.get(inner.id);
    assert.equal(instances(clonedInner).disabled, true, 'hidden copies inherit the same ancestor restriction');
    assert.throws(() => clonedMiddle.inst.patch.setParam(inner.id, 'instances', 2), /parent PATCH/);

    const invalid = { modules: [{ id: 1, type: 'PATCH', values: { instances: 16 } }], cables: [] };
    const before = middle.inst.patch.toJSON();
    const nodes = g.nodes.size;
    await assert.rejects(middle.inst.patch.addModule('PATCH', { values: { instances: 16 } }), /nesting path/);
    await assert.rejects(middle.inst.patch.pasteMany(invalid), /nesting path/);
    await assert.rejects(middle.inst.patch.pasteMany(invalid), (error) => {
        assert.match(error.message, /256 copies/);
        assert.match(error.message, /memory use/);
        assert.match(error.message, /audio dropouts/);
        assert.match(error.message, /Keep Instances at 1/);
        return true;
    });
    await assert.rejects(middle.inst.patch.load(invalid), /nesting path/);
    assert.deepEqual(middle.inst.patch.toJSON(), before, 'invalid imports are rejected before modifying the patch');
    assert.equal(g.nodes.size, nodes, 'invalid imports do not allocate DSP copies');

    const invalidProject = r.toJSON();
    const nested = invalidProject.modules.find((m) => m.id === outer.id).patch
        .modules.find((m) => m.id === middle.id).patch.modules.find((m) => m.id === inner.id);
    nested.values.instances = 16;
    await assert.rejects(r.load(invalidProject), /nesting path/);
    const { Engine } = await import('../src/engine.js');
    const { PROJECT_FORMAT } = await import('../src/fileformat.js');
    const live = new Engine();
    live.root = r;
    await assert.rejects(live.loadProject({ format: PROJECT_FORMAT, version: 1, patch: invalidProject }), /nesting path/);
    assert.ok(!live.loadingProject, 'rejected projects do not leave playback synchronization suspended');
    assert.equal(outer.inst.clones.length, 1, 'invalid project loads preserve the current project');

    r.setParam(outer.id, 'instances', 1);
    await outer.inst.sync();
    assert.equal(innerSlider.disabled, false, 'reducing an ancestor to one unlocks descendants');
    assert.equal(mappedSlider.disabled, false);
    middle.inst.patch.setParam(inner.id, 'instances', 2);
    await inner.inst.sync();
    const saved = r.toJSON();
    await r.load(saved);
    assert.deepEqual(r.toJSON(), saved, 'valid nested projects round-trip');
    r.destroy();
}

// ---- ADSR: notes (direct or through a MULTIMIDI cable) trigger an envelope that modulates a controller ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const mm = await r.addModule('MULTIMIDI');
    const osc = await r.addModule('OSC');
    const env = await r.addModule('ADSR');
    const k = kernel(env.inst.node);
    const sent = []; // gate changes of the envelope kernel
    const gate = k.gate.bind(k);
    k.gate = (on, peak) => { sent.push(on ? { type: 'gate', on, peak } : { type: 'gate', on }); gate(on, peak); };
    assert.ok(r.connect(mm.id, env.id), 'MULTIMIDI -> ADSR (MIDI cable)');
    assert.ok(r.connect(env.id, osc.id), 'ADSR -> OSC (control cable)');
    assert.ok(r.connect(mm.id, osc.id));
    assert.equal(r.connect(osc.id, env.id), false, 'ADSR has no audio input');
    assert.match(env.inst.params().find((p) => p.id === 'outController').format(2), /Deform Waveform/);

    r.setParam(env.id, 'outController', 2); // OSC duty 0..100
    r.setParam(env.id, 'outMin', 10);
    r.setParam(env.id, 'outMax', 90);
    mm.inst.noteOn(1, 60, 0.5);
    mm.inst.noteOn(2, 64, 0.5);
    const gates = () => sent.filter((m) => m.type === 'gate');
    assert.equal(gates().length, 2, 'every note retriggers');
    assert.equal(gates()[0].on, true);
    mm.inst.noteOff(1);
    assert.equal(gates().length, 2, 'still held: no release');
    mm.inst.noteOff(2);
    assert.deepEqual(gates().at(-1), { type: 'gate', on: false }, 'last note off releases');

    r.setParam(env.id, 'trigger', 1); // legato
    env.inst.noteOn(10, 60, 1);
    env.inst.noteOn(11, 62, 1);
    assert.equal(gates().length, 4, 'legato: only the first held note triggers');
    r.setParam(env.id, 'velocity', 100);
    env.inst.noteOff(10); env.inst.noteOff(11);
    env.inst.noteOn(12, 60, 0.25);
    assert.equal(gates().at(-1).peak, 0.25, 'velocity scales the peak');

    // the real envelope runs: attack (10 ms) reaches the peak 0.25 -> 10 + 0.25 × 80 = 30 %
    render(10);
    assert.equal(k.stage, 2, 'decaying after the attack');
    assert.ok(osc.values.duty > 10 && osc.values.duty <= 30, `envelope drives the duty (${osc.values.duty})`);
    assert.equal(kernel(osc.inst.node).p.duty, osc.values.duty, 'applied in the OSC kernel');
    set(env, 0.5);
    assert.equal(osc.values.duty, 50, 'envelope 0.5 = middle of 10..90 %');
    set(env, 0);
    assert.equal(osc.values.duty, 10, 'the real controller value follows the envelope');
    r.removeModule(env.id);
    assert.equal(osc.values.duty, 10, 'deleting the ADSR keeps the last value');
}

// ---- ENVELOPE: notes play a drawn curve over Envelope Length onto Out Controller (Out Min..Out Max) ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const mm = await r.addModule('MULTIMIDI');
    const osc = await r.addModule('OSC');
    const env = await r.addModule('ENVELOPE');
    assert.equal(env.values.length, 1000, 'default length 1 s');
    assert.equal(env.state.points.length, 3, 'default curve');
    assert.ok(r.connect(mm.id, env.id), 'MULTIMIDI -> ENVELOPE (MIDI cable)');
    assert.ok(r.connect(env.id, osc.id), 'ENVELOPE -> OSC (control cable)');
    assert.equal(r.connect(osc.id, env.id), false, 'ENVELOPE has no audio input');
    assert.match(env.inst.params().find((p) => p.id === 'outController').format(2), /Deform Waveform/);

    r.setState(env.id, { points: [{ x: 0, y: 1, r: 0 }, { x: 1, y: 0, r: 0 }] }); // falling ramp
    r.setParam(env.id, 'outController', 2); // OSC duty 0..100
    r.setParam(env.id, 'outMin', 20);
    r.setParam(env.id, 'outMax', 60);
    r.setParam(env.id, 'length', 0);
    render(4);
    assert.equal(osc.values.duty, 50, 'idle leaves the OSC duty unchanged until a note triggers the envelope');
    mm.inst.noteOn(1, 60, 1);
    render(2);
    assert.equal(osc.values.duty, 20, 'length 0: the end of the curve = Out Min');
    r.setParam(env.id, 'length', 10000);
    assert.equal(env.inst.playhead, null, 'finished (length 0): no playhead');
    let seen = 0;
    env.inst.onPlayhead = () => seen++;
    env.inst.noteOn(2, 60, 1);
    render(2);
    assert.ok(env.inst.playhead && env.inst.playhead.pos < 0.01 && seen > 0, 'the playhead position reaches the panel');
    assert.ok(osc.values.duty > 59.9 && osc.values.duty <= 60, `restarts at the top = Out Max (${osc.values.duty})`);
    assert.equal(kernel(osc.inst.node).p.duty, osc.values.duty, 'applied in the OSC kernel');

    // Loop mode: note-offs through the MULTIMIDI cable reach the kernel; releasing all notes stops it
    assert.deepEqual(env.def.params.map((p) => p.id), ['mode', 'length', 'outController', 'outMin', 'outMax', 'outSmooth'], 'mode first, Out block last');
    r.setParam(env.id, 'mode', 1);
    const ek = kernel(env.inst.node);
    env.inst.allOff(); // the notes above were never released
    render(1);
    assert.equal(ek.mode, 1);
    mm.inst.noteOn(10, 60, 1);
    render(2);
    assert.ok(ek.running && ek.held.size === 1, 'looping while the note is held');
    mm.inst.noteOff(10);
    await new Promise((res) => setTimeout(res, 20)); // MULTIMIDI schedules on the audio clock
    render(2);
    assert.equal(ek.held.size, 0, 'note-off reached the ENVELOPE');
    assert.equal(ek.running, false, 'all notes released: the loop stops');
    r.setParam(env.id, 'mode', 0);

    const json = JSON.parse(JSON.stringify(r.toJSON()));
    assert.deepEqual(json.modules.find((m) => m.type === 'ENVELOPE').state.points.map((p) => p.y), [1, 0], 'curve saved');
    const r2 = await PatchRuntime.create(engine, dsp.destination);
    await r2.load(json);
    const env2 = [...r2.modules.values()].find((m) => m.def.type === 'ENVELOPE');
    assert.equal(env2.values.length, 10000, 'length loaded');
    assert.equal(kernel(env2.inst.node).table[0], 1, 'curve loaded into the kernel');
    r2.destroy();
    r.removeModule(env.id);
    r.destroy();
}

// ---- SOUND2CTL: audio input with a control-only output ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const src = await r.addModule('OSC');
    const ctl = await r.addModule('SOUND2CTL');
    const target = await r.addModule('AMP');
    const mm = await r.addModule('MULTIMIDI');
    assert.deepEqual(ctl.def.params.map((p) => p.id), ['rate', 'outController', 'outMin', 'outMax', 'outSmooth'], 'Out block last');
    assert.ok(r.connect(src.id, ctl.id), 'audio input');
    assert.ok(r.connect(ctl.id, target.id), 'controller output');
    r.setParam(ctl.id, 'outController', 1); // AMP amplification
    assert.equal(r.connect(mm.id, ctl.id), false, 'no MIDI input');
    assert.match(ctl.inst.params().find((p) => p.id === 'outController').format(1), /Amplification/);
    render();
    assert.equal(target.values.amp, 2, 'silent voltage is the midpoint of the range');
    assert.ok(graph.order.some((n) => n.h === src.inst.node.h), 'inaudible input is rendered');
    r.setParam(ctl.id, 'outMin', 20);
    r.setParam(ctl.id, 'outMax', 60);
    render();
    assert.equal(target.values.amp, 1.6, 'trimming maps into the target range');
    r.setParam(ctl.id, 'outController', 2);
    render();
    assert.equal(target.values.amp, 1.6, 'the old controller keeps its last value');
    assert.equal(target.values.pan, -0.2);
    const saved = JSON.parse(JSON.stringify(r.toJSON()));
    const restored = await PatchRuntime.create(engine, dsp.destination);
    await restored.load(saved);
    render();
    assert.equal(restored.modules.get(target.id).values.pan, -0.2, 'routing and trim survive save/load');
    const [copySrc, copyCtl, copyTarget] = await r.duplicateMany([src.id, ctl.id, target.id], 10, 10);
    render();
    assert.equal(copyTarget.values.pan, -0.2, 'copied control chain works');
    assert.ok(r.cables.some((c) => c.from === copySrc.id && c.to === copyCtl.id));
    r.disconnect(r.cables.find((c) => c.from === ctl.id && c.to === target.id));
    assert.ok(!r.isDriven(target.id, 'pan'), 'disconnected');
    assert.equal(target.values.pan, -0.2, 'disconnect keeps the last value');
    r.removeModule(copyCtl.id);
    assert.equal(copyTarget.values.pan, -0.2, 'deleting the converter keeps it too');
    r.destroy();
    restored.destroy();
}

// ---- LFO Frequency Unit MIDI Pitch: the LFO runs at the frequency of the notes cabled into it ----
{
    const { lfoRateHz, MIDI_UNIT } = await import('../src/modules/lfo.js');
    const r = await PatchRuntime.create(engine, dsp.destination);
    const mm = await r.addModule('MULTIMIDI');
    const lfo = await r.addModule('LFO');
    const unit = lfo.def.params.find((p) => p.id === 'unit');
    assert.equal(unit.options.at(-1), 'MIDI Pitch (use incoming MIDI pitch)', 'appended as the last option');
    assert.deepEqual([MIDI_UNIT, unit.max, unit.default], [unit.options.length - 1, unit.options.length - 1, 0]);
    assert.equal(lfo.def.liveMidi, false, 'the MIDI keyboard keeps playing the synth');
    assert.equal(lfoRateHz(5, MIDI_UNIT, 120, 69), 440);
    assert.equal(lfoRateHz(5, MIDI_UNIT, 120, null), 0, 'no note yet: stands still');
    assert.equal(lfo.def.params.find((p) => p.id === 'freq').format(5, { unit: MIDI_UNIT }), 'MIDI pitch (ignored)');
    assert.ok(r.connect(mm.id, lfo.id), 'MULTIMIDI -> LFO (MIDI cable)');
    const k = kernel(lfo.inst.node);
    r.setParam(lfo.id, 'unit', MIDI_UNIT);
    r.setParam(lfo.id, 'freq', 7);
    assert.equal(k.rate, 0, 'Frequency is ignored; nothing to follow yet');
    mm.inst.noteOn(1, 45, 1); // A2 (MULTIMIDI transpose 0)
    assert.equal(k.rate, 110);
    mm.inst.noteOff(1);
    assert.equal(k.rate, 110, 'keeps the last pitch');
    r.setParam(lfo.id, 'unit', 0);
    assert.equal(k.rate, 7, 'back to Hz: Frequency counts again');
    r.setParam(lfo.id, 'unit', MIDI_UNIT);
    assert.equal(k.rate, 110);

    // with sound cabled in too: a tremolo at the note frequency (audio-rate amplitude modulation)
    r.setParam(lfo.id, 'mode', 1);
    const src = await r.addModule('OSC');
    kernel(src.inst.node).process = (_i, o) => { o[0][0].fill(1); o[0][1].fill(1); return true; };
    assert.ok(r.connect(src.id, lfo.id));
    assert.ok(r.connect(lfo.id, 0));
    assert.equal(r.signals(lfo, r.modules.get(0)).audio, true);
    mm.inst.noteOn(2, 69, 1); // 440 Hz
    const g = [];
    for (let b = 0; b < 75; b++) { render(1); g.push(...graph.nodes.get(lfo.inst.node.h).outs[0][0]); } // 0.2 s
    let rises = 0;
    for (let j = 1; j < g.length; j++) if (g[j - 1] < 0.5 && g[j] >= 0.5) rises++;
    assert.ok(Math.abs(rises - 88) <= 1, `MIDI + audio: the sound pulses at 440 Hz (${rises} in 0.2 s)`);
    mm.inst.noteOff(2);

    // projects saved before the labels were renamed (Freq Unit, Freq Hz, Drift Freq, Filter Freq):
    // values are saved by controller id, which stayed the same
    const old = {
        modules: [
            { id: 0, type: 'OUTPUT', x: 0, y: 0, values: {} },
            { id: 1, type: 'LFO', x: 0, y: 0, values: { unit: MIDI_UNIT, freq: 3 } },
            { id: 2, type: 'DISTORTION', x: 0, y: 0, values: { frequency: 8000 } },
            { id: 3, type: 'MULTIMIDI', x: 0, y: 0, values: { drift: 0.25, driftFreq: 4, velDriftFreq: 5 } },
            { id: 4, type: 'ECHO', x: 0, y: 0, values: { cutoff: 2000 } },
            { id: 5, type: 'VIBRATO', x: 0, y: 0, values: { unit: 2 } },
        ],
        cables: [],
    };
    const loaded = await PatchRuntime.create(engine, dsp.destination);
    await loaded.load(old);
    const val = (id, pid) => loaded.modules.get(id).values[pid];
    assert.deepEqual([val(1, 'unit'), val(1, 'freq'), val(2, 'frequency'), val(3, 'drift'), val(3, 'driftFreq'), val(3, 'velDriftFreq'), val(4, 'cutoff'), val(5, 'unit')], [MIDI_UNIT, 3, 8000, 0.25, 4, 5, 2000, 2]);
    const label = (id, pid) => loaded.modules.get(id).def.params.find((p) => p.id === pid).label;
    assert.deepEqual([label(1, 'unit'), label(2, 'frequency'), label(3, 'drift'), label(3, 'driftFreq'), label(4, 'cutoff'), label(5, 'unit')],
        ['Frequency Unit', 'Frequency', 'Pitch Drift', 'Pitch Drift Frequency', 'Filter Frequency', 'Frequency Unit']);
    loaded.destroy();
    r.destroy();
}

// ---- VELOCITY2CTL: the newest note's velocity drives a controller (through Out Min..Out Max) ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const mm = await r.addModule('MULTIMIDI');
    const osc = await r.addModule('OSC');
    const v2c = await r.addModule('VELOCITY2CTL');
    assert.ok(r.connect(mm.id, v2c.id), 'MULTIMIDI -> VELOCITY2CTL (MIDI cable)');
    assert.ok(r.connect(v2c.id, osc.id), 'VELOCITY2CTL -> OSC (control cable)');
    assert.equal(r.connect(osc.id, v2c.id), false, 'no audio input');
    assert.deepEqual(v2c.def.params.map((p) => p.id), ['noteOffAction', 'outController', 'outMin', 'outMax', 'outSmooth'], 'Out block last');
    assert.match(v2c.inst.params().find((p) => p.id === 'outController').format(2), /Deform Waveform/);

    r.setParam(v2c.id, 'outController', 2); // OSC duty 0..100
    render(2);
    r.setParam(osc.id, 'duty', 70);
    render(2);
    assert.equal(osc.values.duty, 70, 'nothing driven before the first note');
    mm.inst.noteOn(1, 60, 0.5);
    render(1); // the graph applies the value on the next render quantum
    render(1);
    assert.equal(osc.values.duty, 50, 'velocity 0.5 = middle of 0..100 %');
    r.setParam(v2c.id, 'outMin', 20);
    r.setParam(v2c.id, 'outMax', 60);
    render(1);
    assert.equal(osc.values.duty, 40, 'Out Min / Out Max re-apply the held velocity at once');
    mm.inst.noteOn(2, 64, 1);
    render(1);
    assert.equal(osc.values.duty, 60, 'newest note wins');
    mm.inst.noteMod(1, 60, 0);
    render(1);
    assert.equal(osc.values.duty, 60, 'older notes do not change it');
    mm.inst.noteMod(2, 64, 0.25);
    render(1);
    assert.equal(osc.values.duty, 30, 'velocity curve of the newest note is followed');
    mm.inst.noteOff(2);
    mm.inst.noteOff(1);
    render(1);
    assert.equal(osc.values.duty, 30, 'value is held after note off');
    v2c.inst.noteOn(3, 60, 0);
    render(1);
    assert.equal(osc.values.duty, 20, 'velocity 0 = Out Min');

    // Noteoff Action: Control Down -> Out Min, Control Up -> Out Max when the newest note ends
    const action = v2c.def.params.find((p) => p.id === 'noteOffAction');
    assert.deepEqual(action.options, ['Do Nothing', 'Control Down', 'Control Up']);
    assert.equal(action.default, 0);
    r.setParam(v2c.id, 'noteOffAction', 2);
    mm.inst.noteOn(4, 60, 0.5);
    mm.inst.noteOn(5, 62, 0.75);
    render(1);
    assert.equal(osc.values.duty, 50);
    mm.inst.noteOff(4);
    render(1);
    assert.equal(osc.values.duty, 50, 'an older note ending does nothing');
    mm.inst.noteOff(5);
    render(1);
    assert.equal(osc.values.duty, 60, 'Control Up = Out Max');
    r.setParam(v2c.id, 'noteOffAction', 1);
    mm.inst.noteOn(6, 60, 0.5);
    render(1);
    assert.equal(osc.values.duty, 40);
    mm.inst.noteOff(6);
    render(1);
    assert.equal(osc.values.duty, 20, 'Control Down = Out Min');
    v2c.inst.noteOn(7, 60, 0.5);
    render(1);
    v2c.inst.allOff();
    render(1);
    assert.equal(osc.values.duty, 20, 'all notes off releases too');
    r.setParam(v2c.id, 'noteOffAction', 0);
    v2c.inst.noteOn(8, 60, 0.5);
    v2c.inst.noteOff(8);
    render(1);
    assert.equal(osc.values.duty, 40, 'Do Nothing holds the value');
    r.removeModule(v2c.id);
    assert.equal(osc.values.duty, 40, 'deleting it keeps the last value');
}

// ---- MULTICTL: one Value drives chosen controllers of every connected module ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const mc = await r.addModule('MULTICTL');
    const o1 = await r.addModule('OSC');
    const o2 = await r.addModule('OSC');
    const amp = await r.addModule('AMP');
    assert.equal(mc.def.params[0].id, 'value', 'Value is the first controller');
    assert.deepEqual(mc.state, { routes: [] });
    assert.ok(r.connect(mc.id, o1.id) && r.connect(mc.id, o2.id) && r.connect(mc.id, amp.id));
    assert.equal(r.connect(o1.id, mc.id), false, 'no input');
    render(2);
    const decay0 = o1.values.decay;
    const release0 = o1.values.release;
    assert.equal(o1.values.decay, decay0, 'nothing routed yet: nothing modulated');

    // decay on both OSCs, gain on the AMP (two controllers on one module are possible too)
    r.setState(mc.id, { routes: [{ to: o1.id, param: 'decay' }, { to: o2.id, param: 'decay' }, { to: o2.id, param: 'release' }, { to: amp.id, param: 'amp' }] });
    r.setParam(mc.id, 'value', 100);
    render(1); render(1);
    assert.equal(o1.values.decay, 10);
    assert.equal(o2.values.decay, 10);
    assert.equal(o2.values.release, 10);
    assert.equal(o1.values.release, release0, 'only routed controllers move');
    assert.equal(amp.values.amp, 4);
    r.setParam(mc.id, 'outMax', 50);
    r.setParam(mc.id, 'value', 0);
    render(1);
    assert.equal(o1.values.decay, 0.001, 'Value 0 = Out Min of each slider');
    r.setParam(mc.id, 'value', 100);
    render(1);
    assert.ok(Math.abs(o1.values.decay - 5) < 0.01, 'Value 100 % = Out Max (50 %) of the range');
    assert.match(mc.inst.params()[0].format(100, mc.values), /→ 4 controllers/, 'mixed routes: count');

    // unrouting keeps the controller's last value
    r.setState(mc.id, { routes: mc.state.routes.filter((x) => !(x.to === o2.id && x.param === 'release')) });
    assert.ok(!r.isDriven(o2.id, 'release'));
    assert.ok(Math.abs(o2.values.release - 5) < 0.01, 'last value kept');

    // a new OSC copies the routes of the OSCs; another type does not
    const o3 = await r.addModule('OSC');
    r.connect(mc.id, o3.id);
    assert.deepEqual(mc.state.routes.filter((x) => x.to === o3.id).map((x) => x.param), ['decay']);
    render(1);
    assert.ok(Math.abs(o3.values.decay - 5) < 0.01);
    const flt = await r.addModule('FILTER');
    r.connect(mc.id, flt.id);
    assert.ok(!mc.state.routes.some((x) => x.to === flt.id));

    // disconnecting forgets that module's routes; its controller keeps the last value
    r.disconnect(r.cables.find((c) => c.from === mc.id && c.to === o1.id));
    assert.ok(!mc.state.routes.some((x) => x.to === o1.id));
    assert.ok(!r.isDriven(o1.id, 'decay'));
    assert.ok(Math.abs(o1.values.decay - 5) < 0.01);
    r.setState(mc.id, { routes: mc.state.routes.filter((x) => x.to !== amp.id) });
    assert.match(mc.inst.params()[0].format(100, mc.values), /Decay \(s\) ×2/, 'one shared controller: shown with its value');

    // saved and restored; copies route to the copies
    const saved = JSON.parse(JSON.stringify(r.toJSON()));
    assert.deepEqual(saved.modules.find((m) => m.id === mc.id).state, mc.state);
    const r2 = await PatchRuntime.create(engine, dsp.destination);
    await r2.load(saved);
    assert.deepEqual(r2.modules.get(mc.id).state, mc.state);
    render(1);
    assert.ok(r2.isDriven(o2.id, 'decay'), 'routes work after loading');
    r2.setParam(o2.id, 'decay', 1);
    render(1);
    assert.ok(Math.abs(r2.modules.get(o2.id).values.decay - 5) < 0.01, 'and drive it after loading');
    const [mc2, o2b] = await r.duplicateMany([mc.id, o2.id], 10, 10);
    assert.deepEqual(mc2.state.routes.map(({ to, param }) => ({ to, param })), [{ to: o2b.id, param: 'decay' }], 'routes inside the copied group follow the copies');
    const pasted = await r.pasteMany(r.copyMany([mc.id, o2.id]), { x: 0, y: 0 });
    assert.deepEqual(pasted[0].state.routes.map(({ to, param }) => ({ to, param })), [{ to: pasted[1].id, param: 'decay' }]);
    assert.ok(r.cables.some((c) => c.from === pasted[0].id && c.to === pasted[1].id));

    // invalid state is cleaned up; deleting the MULTICTL keeps the values it set
    assert.deepEqual(mc.def.normalizeState({ routes: [{ to: 'x', param: 1 }, { to: 2, param: 'gain' }, { to: 2, param: 'gain' }] }), { routes: [{ to: 2, param: 'gain', key: 1 }] });
    r.removeModule(mc.id);
    assert.ok(!r.isDriven(o2.id, 'decay') && !r.isDriven(o3.id, 'decay'));
    assert.ok(Math.abs(o3.values.decay - 5) < 0.01);
}

// ---- MULTICTL route ranges: every route has its own Min / Max controllers, automatable ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const mc = await r.addModule('MULTICTL');
    const o1 = await r.addModule('OSC');
    const o2 = await r.addModule('OSC');
    r.connect(mc.id, o1.id); r.connect(mc.id, o2.id);
    r.setState(mc.id, { routes: [{ to: o1.id, param: 'decay' }, { to: o2.id, param: 'decay' }] });
    assert.deepEqual(mc.state.routes.map((x) => x.key), [1, 2], 'routes without a key get one');
    const ps = mc.inst.params();
    assert.deepEqual(ps.map((p) => p.id), ['value', 'outMin', 'outMax', 'r1Min', 'r1Max', 'r2Min', 'r2Max'], 'numbered after Out Max, in route order');
    assert.equal(ps[4].label, `#${o1.id} Decay (s) Max`);
    assert.ok(ps.slice(3).every((p) => p.panel === false), 'the Routes view shows them, not the controller list');
    assert.equal(mc.values.r1Min, 0); assert.equal(mc.values.r1Max, 100);

    r.setParam(mc.id, 'value', 100);
    r.setParam(mc.id, 'r1Max', 50);
    render(1);
    assert.ok(Math.abs(o1.values.decay - 5) < 0.01, 'route 1 stops at its own Max');
    assert.equal(o2.values.decay, 10, 'route 2 keeps the full range');
    r.setParam(mc.id, 'outMax', 50);
    render(1);
    assert.ok(Math.abs(o1.values.decay - 2.5) < 0.01, 'inside Out Min..Out Max');
    assert.ok(Math.abs(o2.values.decay - 5) < 0.01);
    r.setParam(mc.id, 'outMax', 100);
    r.setParam(mc.id, 'r2Min', 100); r.setParam(mc.id, 'r2Max', 0);
    render(1);
    assert.equal(o2.values.decay, 0.001, 'Min above Max turns the route around');
    assert.match(mc.inst.params()[0].format(100, mc.values), /Decay \(s\) ×2/, 'own ranges: no single value shown');

    // automation clips drive them by their number
    assert.ok(r.automate('a', mc.id, 4, 0.2));
    render(1);
    assert.equal(mc.values.r1Max, 20);
    assert.ok(Math.abs(o1.values.decay - 2) < 0.01, 'automated range applies on the audio thread');
    // and an LFO on it (Out Controller = its number) drives it like any controller
    const lfo = await r.addModule('LFO', { values: { outController: 4 } });
    r.connect(lfo.id, mc.id);
    assert.ok(r.isDriven(mc.id, 'r1Max'), 'LFO drives the route range');

    // saved and restored with their values; old projects (routes without key) still load
    const saved = JSON.parse(JSON.stringify(r.toJSON()));
    const r2 = await PatchRuntime.create(engine, dsp.destination);
    await r2.load(saved);
    const mcb = r2.modules.get(mc.id);
    assert.deepEqual([mcb.values.r2Min, mcb.values.r2Max], [100, 0]);
    r2.setParam(mc.id, 'value', 100);
    render(1);
    assert.equal(r2.modules.get(o2.id).values.decay, 0.001, 'restored range reaches the DSP');

    // a new OSC copies the routes with their ranges
    const o3 = await r.addModule('OSC');
    r.connect(mc.id, o3.id);
    const copied = mc.state.routes.find((x) => x.to === o3.id);
    assert.ok(copied && copied.key === 3);
    assert.deepEqual([mc.values.r3Min, mc.values.r3Max], [0, mc.values.r1Max], 'copied from the first OSC route');

    // removed routes take their controllers along; a new route never reuses an old range
    r.disconnect(r.cables.find((c) => c.from === mc.id && c.to === o2.id));
    assert.ok(!('r2Min' in mc.values) && !('r2Max' in mc.values));
    r.setState(mc.id, { routes: [...mc.state.routes, { to: o2.id, param: 'release', key: 9 }] });
    assert.deepEqual([mc.values.r9Min, mc.values.r9Max], [0, 100]);
    const { nextRouteKey } = await import('../src/modules/multictl.js');
    assert.equal(nextRouteKey([{ key: 2 }], { r7Max: 3 }), 8, 'stale range values count');
}

// ---- WAVESHAPER: curve state is saved, duplicated and mirrored to Patch instances ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const ws = await r.addModule('WAVESHAPER');
    assert.deepEqual(ws.state.points.map((p) => [p.x, p.y]), [[0, 0], [1, 1]], 'default = identity');
    const k = kernel(ws.inst.node);
    const before = k.table;
    assert.ok(Math.abs(before[0] + 1) < 1e-6 && Math.abs(before.at(-1) - 1) < 1e-6 && Math.abs(before[2048]) < 1e-3, 'identity table');
    r.setState(ws.id, { points: [{ x: 0, y: 0 }, { x: 0.3, y: 0.9, r: 0.5 }, { x: 1, y: 1 }] });
    assert.notEqual(k.table, before, 'new curve reaches the shaper');
    assert.ok(k.table[3500] > 0.9, 'boosted');
    r.setParam(ws.id, 'oversample', 2);
    assert.equal(k.os, 4);
    // audio: OSC -> WAVESHAPER -> OUT, a boosting curve raises the level, Dry/Wet 0 % is the input
    {
        const osc = await r.addModule('OSC', { values: { wave: 0 } });
        r.connect(osc.id, ws.id); r.connect(ws.id, 0);
        const go = graph.nodes.get(osc.inst.node.h);
        const gw = graph.nodes.get(ws.inst.node.h);
        osc.inst.noteOn(1, 57, 1);
        let inPk = 0; let outPk = 0;
        for (let i = 0; i < 100; i++) {
            render(1);
            if (i < 50) continue;
            for (let j = 0; j < 128; j++) { inPk = Math.max(inPk, Math.abs(go.outs[0][0][j])); outPk = Math.max(outPk, Math.abs(gw.outs[0][0][j])); }
        }
        assert.ok(outPk > inPk * 1.5, `curve boosts quiet input (${inPk} -> ${outPk})`);
        r.setParam(ws.id, 'mix', 0);
        render(100);
        const diff = go.outs[0][0].reduce((m, v, j) => Math.max(m, Math.abs(v - gw.outs[0][0][j])), 0);
        assert.ok(diff < 1e-6, 'dry only = the input');
        r.setParam(ws.id, 'mix', 100);
        osc.inst.allOff();
        r.removeModule(osc.id);
    }

    const json = JSON.parse(JSON.stringify(r.toJSON()));
    assert.equal(json.modules.find((m) => m.type === 'WAVESHAPER').state.points.length, 3, 'curve saved');
    const r2 = await PatchRuntime.create(engine, dsp.destination);
    await r2.load(json);
    assert.deepEqual(r2.modules.get(ws.id).state, ws.state, 'curve loaded');
    const dup = await r.duplicate(ws.id);
    assert.deepEqual(dup.state, ws.state);
    assert.notEqual(dup.state, ws.state, 'duplicate gets its own copy');
    await r.load({ modules: [{ id: 0, type: 'OUT', values: {} }, { id: 1, type: 'WAVESHAPER', values: {}, state: { points: [{ x: 0.5, y: 2 }] } }], cables: [] });
    assert.equal(r.modules.get(1).state.points.length, 2, 'broken curves are repaired on load');

    // Patch instances mirror the curve
    const pm = await r.addModule('PATCH');
    const ip = pm.inst.patch;
    const o = await ip.addModule('OSC');
    const w = await ip.addModule('WAVESHAPER');
    r.setParam(pm.id, 'inputModule', o.id);
    r.setParam(pm.id, 'instances', 3);
    await pm.inst.sync();
    ip.setState(w.id, { points: [{ x: 0, y: 0 }, { x: 0.5, y: 1 }, { x: 1, y: 1 }] });
    await pm.inst.sync();
    assert.ok(pm.inst.clones.every((c) => c.modules.get(w.id).state.points[1].y === 1), 'copies follow the curve');
}

// automation clips drive a controller by number for real: the last value stays after the clip
{
    const target = await root.addModule('OSC', { x: 300, y: 300 });
    const { paramsOf, fromNorm } = await import('../src/params.js');
    const ps = paramsOf(target);
    const seen = [];
    root.engine.onDrive = (t, pid, v) => seen.push({ t: t.id, pid, v });
    const changes = [];
    const watch = () => changes.push(1);
    root.watchers.add(watch);
    const p1 = ps[1];
    assert.equal(root.automate(77, target.id, 1, 0.5), true);
    assert.equal(target.values[p1.id], fromNorm(p1, 0.5), 'the real value moves');
    assert.equal(kernel(target.inst.node).p[p1.id], fromNorm(p1, 0.5), 'and is applied');
    assert.equal(root.toJSON().modules.find((m) => m.id === target.id).values[p1.id], fromNorm(p1, 0.5), 'and saved');
    assert.equal(changes.length, 0, 'no undo step (no change notification)');
    assert.deepEqual(seen.at(-1), { t: target.id, pid: p1.id, v: fromNorm(p1, 0.5) });
    // switching controller: the old one keeps its last value
    const p2 = ps[2];
    root.automate(77, target.id, 2, 1);
    assert.equal(target.values[p1.id], fromNorm(p1, 0.5));
    assert.equal(target.values[p2.id], fromNorm(p2, 1));
    // the clip ends: the controller keeps its last value
    root.automate(78, target.id, 2, 0);
    root.automate(77, null, 0, null);
    root.automate(78, null, 0, null);
    assert.equal(target.values[p2.id], fromNorm(p2, 0), 'last value stays after the clip');
    assert.equal(kernel(target.inst.node).p[p2.id], fromNorm(p2, 0));
    assert.equal(root.automate(79, 9999, 0, 0.3), false, 'missing module');
    assert.equal(root.automate(79, target.id, 999, 0.3), false, 'missing controller');
    root.watchers.delete(watch);
    root.engine.onDrive = undefined;
}

// ---- Patch: controllers inside mapped to controllers of the Patch module ----
{
    const { paramsOf, fromNorm } = await import('../src/params.js');
    const { normalizeMaps, nextMapKey } = await import('../src/modules/patch.js');
    const r = await PatchRuntime.create(engine, dsp.destination);
    const pm = await r.addModule('PATCH');
    const ip = pm.inst.patch;
    const osc = await ip.addModule('OSC');
    const flt = await ip.addModule('FILTER');
    const cutoff = paramsOf(flt).find((p) => p.id === 'cutoff');
    const kf = () => kernel(flt.inst.node);
    assert.deepEqual(pm.state, { maps: [] }, 'no mappings by default');
    assert.equal(paramsOf(pm).length, 2);

    r.setState(pm.id, { maps: [{ key: 'map1', module: flt.id, param: 'cutoff', label: '' }] });
    const mp = paramsOf(pm)[2];
    assert.equal(mp.id, 'map1');
    assert.deepEqual(paramsOf(pm).map(controllerNumber), [0, 1, 11], 'mapped controllers start at 11 without dummy controllers');
    assert.equal(controllerAt(paramsOf(pm), 11).id, 'map1');
    for (let n = 2; n <= 10; n++) {
        assert.equal(controllerAt(paramsOf(pm), n), undefined, `controller ${n} is reserved`);
        assert.equal(r.automate(1, pm.id, n, 0), false, 'reserved slots do not drive mappings');
    }
    assert.equal(mp.label, 'Cutoff', 'named after the inner controller');
    assert.equal(mp.controllerGroup, 0, 'old mappings default to group 0');
    assert.deepEqual([mp.min, mp.max, mp.scale, mp.default], [20, 20000, 'log', 1000], 'same range as inside');
    assert.equal(mp.format(1000), cutoff.format(1000));
    assert.equal(pm.values.map1, 1000, 'shows the inner value');

    r.setParam(pm.id, 'map1', 500);
    assert.equal(flt.values.cutoff, 500, 'setting it from outside sets (and saves) the inner controller');
    assert.equal(kf().p.cutoff, 500);
    ip.setParam(flt.id, 'cutoff', 800);
    assert.equal(pm.values.map1, 800, 'editing inside shows outside');
    r.setState(pm.id, { maps: [{ key: 'map1', module: flt.id, param: 'cutoff', label: 'Brightness', controllerGroup: 15 }], controllerGroups: { inputModule: 4, instances: 2 } });
    assert.equal(paramsOf(pm)[2].label, 'Brightness', 'custom name');
    assert.deepEqual(paramsOf(pm).map((p) => p.controllerGroup), [4, 2, 15], 'native and mapped groups are independent');

    // saved with the project
    const json = JSON.parse(JSON.stringify(r.toJSON()));
    assert.equal(mod(json, pm.id).state.maps[0].param, controllerNumber(cutoff, paramsOf(flt).indexOf(cutoff)),
        'saved mapping uses the displayed controller number');
    const r2 = await PatchRuntime.create(engine, dsp.destination);
    await r2.load(json);
    const pm2 = r2.modules.get(pm.id);
    assert.deepEqual(pm2.state.maps, pm.state.maps);
    assert.equal(paramsOf(pm2)[2].label, 'Brightness');
    assert.deepEqual(paramsOf(pm2).map((p) => p.controllerGroup), [4, 2, 15], 'groups survive project save and reload');
    assert.deepEqual(paramsOf(pm2).map(controllerNumber), [0, 1, 11], 'old project data gets the new numbers without migration');
    assert.equal(r2.automate(1, pm2.id, 2, 0), false, 'old mapped-controller numbers are not migrated');
    assert.equal(pm2.values.map1, 800, 'loaded value mirrored');
    r2.destroy();

    const legacy = structuredClone(json);
    mod(legacy, pm.id).state.maps[0].param = 'cutoff';
    const r3 = await PatchRuntime.create(engine, dsp.destination);
    await r3.load(legacy);
    const legacyPatch = r3.modules.get(pm.id);
    assert.equal(paramsOf(legacyPatch)[2].label, 'Brightness', 'legacy string mapping loads');
    r3.setParam(pm.id, 'map1', 400);
    assert.equal(legacyPatch.inst.patch.modules.get(flt.id).values.cutoff, 400, 'legacy mapping still drives its target');
    assert.equal(mod(r3.toJSON(), pm.id).state.maps[0].param, controllerNumber(cutoff, paramsOf(flt).indexOf(cutoff)),
        'legacy mappings are saved as numbers');
    r3.destroy();

    // an LFO outside on the mapped controller drives the inner controller for real, shown on both
    const shown = [];
    engine.onDrive = (e, id, v) => shown.push([e.id, id, v]);
    const lfo = await r.addModule('LFO');
    assert.ok(r.connect(lfo.id, pm.id));
    r.setParam(lfo.id, 'outController', 2);
    set(lfo, 0);
    assert.equal(kf().p.cutoff, 800, 'an old modulation target in the reserved range no longer drives the mapping');
    r.setParam(lfo.id, 'outController', 11);
    const outController = lfo.inst.params().find((p) => p.id === 'outController');
    assert.equal(outController.max, 11);
    assert.match(outController.format(11), /Brightness/);
    assert.doesNotMatch(outController.format(2), /Brightness/);
    set(lfo, 0.5);
    const half = fromNorm(cutoff, 0.5);
    assert.equal(kf().p.cutoff, half, 'applied on the inner kernel by the engine graph');
    assert.equal(flt.values.cutoff, half, 'the inner controller takes the value');
    assert.equal(pm.values.map1, half, 'the mapped controller shows it');
    assert.ok(shown.some(([id, pid, v]) => id === pm.id && pid === 'map1' && v === half));

    // every instance follows
    r.setParam(pm.id, 'inputModule', osc.id);
    r.setParam(pm.id, 'instances', 2);
    await pm.inst.sync();
    const copy = () => kernel(pm.inst.clones[0].modules.get(flt.id).inst.node);
    set(lfo, 1);
    assert.equal(kf().p.cutoff, 20000);
    assert.equal(copy().p.cutoff, 20000, 'the instance copy is modulated as well');

    assert.equal(flt.values.cutoff, 20000);
    assert.equal(pm.values.map1, 20000);

    // disconnecting keeps the last value
    r.disconnect(r.cables.find((c) => c.from === lfo.id));
    assert.equal(kf().p.cutoff, 20000);
    assert.equal(copy().p.cutoff, 20000);
    assert.equal(flt.values.cutoff, 20000);
    r.removeModule(lfo.id);

    // automation clips on the mapped controller (by number): every instance, the value stays
    assert.equal(r.automate(5, pm.id, 11, 0), true);
    assert.equal(kf().p.cutoff, 20);
    assert.equal(copy().p.cutoff, 20);
    assert.equal(flt.values.cutoff, 20);
    assert.equal(pm.values.map1, 20);
    r.automate(5, null, 0, null);
    assert.equal(kf().p.cutoff, 20, 'the last value stays after the clip');
    assert.equal(copy().p.cutoff, 20);
    // removing a mapping keeps the inner controller's value
    r.automate(6, pm.id, 11, 1);
    assert.equal(kf().p.cutoff, 20000);
    r.setState(pm.id, { maps: [] });
    assert.equal(kf().p.cutoff, 20000);
    assert.equal('map1' in pm.values, false);
    assert.equal(r.automate(6, pm.id, 11, 0.5), false, 'no mapped controller any more');

    // mapped controllers of a nested Patch can be mapped again one level up
    const nested = await ip.addModule('PATCH');
    const deep = await nested.inst.patch.addModule('AMP');
    ip.setState(nested.id, { maps: [{ key: 'map1', module: deep.id, param: 'amp' }] });
    r.setState(pm.id, { maps: [{ key: 'map2', module: flt.id, param: 'resonance' }, { key: 'map3', module: nested.id, param: 'map1' }] });
    assert.deepEqual(paramsOf(pm).slice(2).map((p) => p.label), ['Resonance', 'Amplification']);
    assert.deepEqual(paramsOf(pm).map(controllerNumber), [0, 1, 11, 12]);
    r.setParam(pm.id, 'map3', 3);
    assert.equal(deep.values.amp, 3, 'reaches the module two levels down');
    assert.equal(pm.values.map3, 3);
    r.automate(7, pm.id, 12, 0);
    assert.equal(deep.values.amp, 0, 'automation reaches it too');
    assert.equal(kernel(deep.inst.node).t[0], 0);
    assert.equal(pm.values.map3, 0, 'and shows on the outer mapped controller');
    r.automate(7, null, 0, null);
    assert.equal(deep.values.amp, 0, 'the last value stays');

    // a mapping whose module is deleted inside is no controller any more (kept as missing)
    ip.removeModule(flt.id);
    assert.deepEqual(paramsOf(pm).slice(2).map((p) => p.id), ['map3']);
    assert.equal('map2' in pm.values, false);
    assert.equal(pm.state.maps.length, 2);

    // duplicates carry the mappings
    const dup = await r.duplicate(pm.id);
    assert.deepEqual(dup.state.maps, pm.state.maps);
    assert.equal(dup.values.map3, 0);

    // state repair
    assert.deepEqual(normalizeMaps({ maps: [
        { key: 'map1', module: 1, param: 'gain' },
        { key: 'map1', module: 2, param: 'gain' }, // duplicate key
        { key: 'map2', module: 1, param: 'gain' }, // same controller twice
        { key: 'x', module: 1, param: 'wave' },
        { key: 'map4', module: -1, param: 'wave' },
        { key: 'map5', module: 1, param: '' },
    ] }).maps, [{ key: 'map1', module: 1, param: 'gain', label: '' }]);
    assert.deepEqual(normalizeMaps(null), { maps: [] });
    assert.deepEqual(normalizeMaps({ maps: [
        { key: 'map1', module: 1, param: 0 },
        { key: 'map2', module: 1, param: -1 },
        { key: 'map3', module: 1, param: 1.5 },
    ] }).maps, [{ key: 'map1', module: 1, param: 0, label: '' }], 'controller zero is valid, negative and fractional numbers are not');
    assert.deepEqual(normalizeMaps({
        maps: [
            { key: 'map1', module: 1, param: 'gain', controllerGroup: 0 },
            { key: 'map2', module: 1, param: 'wave', controllerGroup: 16 },
            { key: 'map3', module: 1, param: 'attack', controllerGroup: '1' },
        ],
        controllerGroups: { inputModule: 15, instances: -1, other: 2 },
    }), {
        maps: [
            { key: 'map1', module: 1, param: 'gain', label: '', controllerGroup: 0 },
            { key: 'map2', module: 1, param: 'wave', label: '' },
            { key: 'map3', module: 1, param: 'attack', label: '' },
        ],
        controllerGroups: { inputModule: 15 },
    }, 'only integer groups 0..15 are retained');
    assert.equal(nextMapKey([{ key: 'map1' }, { key: 'map7' }]), 'map8');
    assert.equal(nextMapKey([]), 'map1');
    engine.onDrive = undefined;
}

// Numeric mappings bind to stable IDs after nested patches finish loading.
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const outer = await r.addModule('PATCH');
    const inner = await outer.inst.patch.addModule('PATCH');
    const osc = await inner.inst.patch.addModule('OSC');
    outer.inst.patch.setState(inner.id, { maps: [
        { key: 'map1', module: osc.id, param: 'attack' },
        { key: 'map2', module: osc.id, param: 'release' },
    ] });
    r.setState(outer.id, { maps: [
        { key: 'map1', module: inner.id, param: 'map2' },
        { key: 'map2', module: 999, param: 'missingLegacy' },
        { key: 'map3', module: 998, param: 23 },
    ] });
    const saved = r.toJSON();
    const outerData = mod(saved, outer.id);
    assert.deepEqual(outerData.state.maps.map((m) => m.param), [12, 'missingLegacy', 23],
        'nested displayed number and unresolved references are saved without guessing');
    assert.ok(mod(outerData.patch, inner.id).state.maps.every((m) => Number.isInteger(m.param)));
    const loaded = await PatchRuntime.create(engine, dsp.destination);
    await loaded.load(saved);
    const outer2 = loaded.modules.get(outer.id);
    const inner2 = outer2.inst.patch.modules.get(inner.id);
    const osc2 = inner2.inst.patch.modules.get(osc.id);
    assert.equal(outer2.state.maps[0].param, 'map2', 'numeric references bind to a stable nested ID');
    outer2.inst.patch.setState(inner2.id, { maps: [...inner2.state.maps].reverse() });
    loaded.setParam(outer2.id, 'map1', 0.7);
    assert.equal(osc2.values.release, 0.7, 'reordering nested controllers does not redirect an existing mapping');
    assert.equal(mod(loaded.toJSON(), outer2.id).state.maps[0].param, 11, 'save uses the new displayed number');
    const pasted = await loaded.pasteMany(loaded.copyMany([outer2.id]));
    assert.equal(pasted[0].state.maps[0].param, 'map2', 'copy and paste resolve numeric references after loading');
    loaded.destroy();
    r.destroy();
}

// MULTICTL route controllers use dynamically assigned displayed numbers.
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const outer = await r.addModule('PATCH');
    const patch = outer.inst.patch;
    const control = await patch.addModule('MULTICTL');
    const osc = await patch.addModule('OSC');
    patch.connect(control.id, osc.id);
    patch.setState(control.id, { routes: [{ to: osc.id, param: 'attack', key: 1 }] });
    r.setState(outer.id, { maps: [{ key: 'map1', module: control.id, param: 'r1Min' }] });
    const params = paramsOf(control);
    const index = params.findIndex((p) => p.id === 'r1Min');
    assert.ok(index >= 0);
    const saved = r.toJSON();
    assert.equal(mod(saved, outer.id).state.maps[0].param, controllerNumber(params[index], index));
    const loaded = await PatchRuntime.create(engine, dsp.destination);
    await loaded.load(saved);
    const outer2 = loaded.modules.get(outer.id);
    const control2 = outer2.inst.patch.modules.get(control.id);
    assert.equal(outer2.state.maps[0].param, 'r1Min', 'dynamic controller numbers bind to their route ID');
    loaded.setParam(outer2.id, 'map1', 42);
    assert.equal(control2.values.r1Min, 42);
    loaded.destroy();
    r.destroy();
}

// Modulation passed out of another Patch also resolves the reserved controller numbering.
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const target = await r.addModule('PATCH');
    const amp = await target.inst.patch.addModule('AMP');
    r.setState(target.id, { maps: [{ key: 'map1', module: amp.id, param: 'amp' }] });
    const source = await r.addModule('PATCH');
    const lfo = await source.inst.patch.addModule('LFO', { values: { outController: 11 } });
    source.inst.patch.connect(lfo.id, 0);
    r.connect(source.id, target.id);
    assert.ok(r.isDriven(target.id, 'map1'), 'passed-out modulation marks controller 11 as driven');
    assert.match(lfo.inst.params().find((p) => p.id === 'outController').format(11), /Amplification/);
    set(lfo, 0);
    assert.equal(amp.values.amp, 0, 'passed-out modulation reaches the mapped inner controller');
    source.inst.patch.setParam(lfo.id, 'outController', 2);
    const saved = r.toJSON();
    const loaded = await PatchRuntime.create(engine, dsp.destination);
    await loaded.load(saved);
    const oldLfo = loaded.modules.get(source.id).inst.patch.modules.get(lfo.id);
    assert.equal(oldLfo.values.outController, 2, 'loading keeps old modulation numbers unchanged');
    assert.equal(loaded.isDriven(target.id, 'map1'), false, 'old saved numbers no longer address a mapped controller');
    assert.deepEqual(paramsOf(loaded.modules.get(target.id)).map(controllerNumber), [0, 1, 11]);
    loaded.destroy();
    r.destroy();
}

// ---- envelopes: Sustain at 0 links Decay and Release ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const o = await r.addModule('OSC');
    assert.deepEqual(['attack', 'decay', 'sustain', 'release'].map((id) => o.values[id]), [0.001, 0.001, 1, 0.001], 'new OSC envelope defaults');
    r.setParam(o.id, 'decay', 0.5);
    assert.equal(o.values.release, 0.001, 'not linked while Sustain > 0');
    r.setParam(o.id, 'sustain', 0);
    assert.equal(o.values.release, 0.001, 'setting Sustain to 0 moves nothing');
    r.setParam(o.id, 'decay', 1.2);
    assert.equal(o.values.release, 1.2, 'decay moves release');
    r.setParam(o.id, 'release', 5);
    assert.equal(o.values.decay, 5, 'release moves decay');
    r.setParam(o.id, 'attack', 0.3);
    assert.equal(o.values.decay, 5);
    assert.deepEqual(o.def.params.filter((p) => ['attack', 'decay', 'release'].includes(p.id)).map((p) => p.max), [10, 10, 10]);
    const a = await r.addModule('ADSR', { values: { sustain: 0 } });
    r.setParam(a.id, 'release', 2);
    assert.equal(a.values.decay, 2, 'ADSR is linked too');
    r.setParam(a.id, 'release', 15);
    assert.equal(a.values.decay, 10, 'clamped to the range of the other controller');
    // a Patch controller mapped to an inner Decay links the inner Release too
    const p = await r.addModule('PATCH');
    const io = await p.inst.patch.addModule('OSC', { values: { sustain: 0 } });
    r.setState(p.id, { maps: [{ key: 'map1', module: io.id, param: 'decay' }] });
    r.setParam(p.id, 'map1', 0.8);
    r.destroy();
}

// ---- rename, copy / paste ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const a = await r.addModule('OSC', { x: 100, y: 50 });
    const b = await r.addModule('PATCH', { x: 200, y: 80 });
    await b.inst.patch.addModule('OSC');
    r.connect(a.id, b.id);
    r.connect(b.id, 0);
    assert.ok(r.rename(a.id, '  Lead   '));
    assert.equal(a.name, 'Lead', 'trimmed');
    assert.equal(r.rename(99, 'x'), false);
    r.rename(b.id, 'x'.repeat(80));
    assert.equal(b.name.length, 40, 'capped');
    r.rename(b.id, '   ');
    assert.equal('name' in b, false, 'empty restores the default');
    r.rename(0, 'Main');
    const json = r.toJSON();
    assert.equal(json.modules.find((m) => m.id === a.id).name, 'Lead');
    assert.equal(json.modules.find((m) => m.id === b.id).name, undefined);
    const r2 = await PatchRuntime.create(engine, dsp.destination);
    await r2.load(json);
    assert.equal(r2.modules.get(a.id).name, 'Lead', 'name survives save / load');
    assert.equal(r2.modules.get(0).name, 'Main', 'Output can be renamed');
    const [dup] = await r.duplicateMany([a.id], 10, 10);
    assert.equal(dup.name, 'Lead', 'duplicate keeps the name');

    assert.equal(r.copyMany([0]), null, 'Output alone cannot be copied');
    const clip = r.copyMany([0, a.id, b.id]);
    assert.deepEqual(clip.modules.map((m) => m.id), [a.id, b.id], 'Output skipped');
    assert.deepEqual(clip.cables, [{ from: a.id, to: b.id }], 'only cables inside the group');
    const before = r.modules.size;
    const pasted = await r.pasteMany(clip, { x: 500, y: 400 });
    assert.equal(pasted.length, 2);
    assert.equal(r.modules.size, before + 2);
    assert.ok(pasted.every((m) => ![a.id, b.id].includes(m.id)), 'new numbers');
    assert.deepEqual(pasted.map((m) => [m.x, m.y]), [[500, 400], [600, 430]], 'top-left at the paste point');
    assert.equal(pasted[0].name, 'Lead');
    assert.ok(r.cables.some((c) => c.from === pasted[0].id && c.to === pasted[1].id), 'internal cable reconnected');
    assert.equal(pasted[1].inst.patch.modules.size, 2, 'nested patch copied');
    const off = await r.pasteMany(clip);
    assert.deepEqual([off[0].x, off[0].y], [130, 80], 'default offset');
    // into another patch level (the clipboard is plain data)
    const inner = b.inst.patch;
    const into = await inner.pasteMany(clip, { x: 0, y: 0 });
    assert.equal(into.length, 2);
    assert.ok(inner.cables.some((c) => c.from === into[0].id && c.to === into[1].id));
    assert.deepEqual(await r.pasteMany(null), []);
    r.destroy();
    r2.destroy();
}

// ---- Output: fractional BPM and legacy tempo automation ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const bpm = paramsOf(r.modules.get(0))[0];
    r.setParam(0, 'bpm', 137);
    const saved = JSON.parse(JSON.stringify(r.toJSON()));
    r.automate('tempo', 0, 0, toNorm(bpm, 120.25));
    assert.equal(r.bpm, 120.25);
    assert.equal(r.routesTo(0, 'bpm')[0].step, 0.01);
    const copy = await PatchRuntime.create(engine, dsp.destination);
    await copy.load(saved);
    assert.equal(copy.bpm, 137, 'integer tempos still load exactly');
    copy.setParam(0, 'bpm', 137.25);
    await r.load(JSON.parse(JSON.stringify(copy.toJSON())));
    assert.equal(r.bpm, 137.25, 'fractional BPM survives save/load');
    delete saved.tempoStep;
    await copy.load(saved);
    assert.equal(copy.bpm, 137, 'legacy fixed tempo is unchanged');
    copy.automate('tempo', 0, 0, toNorm(bpm, 120.25));
    assert.equal(copy.bpm, 120, 'legacy tempo curves still round to whole BPM');
    assert.equal(copy.routesTo(0, 'bpm')[0].step, 1, 'legacy modulation keeps its quantisation');
    copy.setParam(0, 'bpm', fromNorm(paramsOf(copy.modules.get(0))[0], toNorm(bpm, 137.25)));
    assert.equal(copy.bpm, 137.25, 'manual edits allow hundredths in legacy projects too');
    const folder = await r.addModule('PATCH');
    await folder.inst.patch.load(saved);
    r.setState(folder.id, { maps: [{ key: 'map1', module: 0, param: 'bpm' }] });
    r.automate('mapped', folder.id, 11, toNorm(bpm, 130.25));
    assert.equal(folder.inst.patch.bpm, 130, 'mapped legacy tempo retains rounding');
    const reloaded = await PatchRuntime.create(engine, dsp.destination);
    await reloaded.load(JSON.parse(JSON.stringify(copy.toJSON())));
    reloaded.automate('tempo', 0, 0, toNorm(bpm, 125.75));
    assert.equal(reloaded.bpm, 126, 'legacy rounding survives resaving');
    r.destroy();
    copy.destroy();
    reloaded.destroy();
}

// ---- Output: song comments, BPM up to 1000 ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const out = r.modules.get(0);
    assert.deepEqual(out.state, { songName: '', creator: '', comment: '' }, 'empty song name, creator and comment by default');
    assert.equal(out.def.params.find((p) => p.id === 'bpm').max, 1000);
    r.setParam(0, 'bpm', 1000);
    assert.equal(r.bpm, 1000);
    r.setState(0, { comment: 'Intro 8 bars\nverse: Em C G D' });
    r.setState(0, { comment: 42, creator: 7, songName: [] });
    assert.deepEqual(out.state, { songName: '', creator: '', comment: '' }, 'normalized');
    r.setState(0, { creator: 'x'.repeat(500), songName: 'y'.repeat(500) });
    assert.equal(out.state.creator.length, 200, 'creator is capped');
    assert.equal(out.state.songName.length, 200, 'song name is capped');
    r.setState(0, { comment: 'Intro 8 bars\nverse: Em C G D', creator: 'Philip', songName: 'Night Drive', junk: 1 });
    assert.deepEqual(out.state, { songName: 'Night Drive', creator: 'Philip', comment: 'Intro 8 bars\nverse: Em C G D' });
    const json = JSON.parse(JSON.stringify(r.toJSON()));
    const r2 = await PatchRuntime.create(engine, dsp.destination);
    await r2.load(json);
    assert.equal(r2.modules.get(0).state.comment, 'Intro 8 bars\nverse: Em C G D', 'saved with the project');
    assert.equal(r2.modules.get(0).state.creator, 'Philip', 'creator saved with the project');
    assert.equal(r2.modules.get(0).state.songName, 'Night Drive', 'song name saved with the project');
    // projects saved before the Song/Patch Name / Creator fields load with them empty
    json.modules.find((m) => m.id === 0).state = { comment: 'old' };
    await r2.load(json);
    assert.deepEqual(r2.modules.get(0).state, { songName: '', creator: '', comment: 'old' });
    assert.equal(r2.bpm, 1000);
    // older projects without Output state load with an empty comment
    delete json.modules.find((m) => m.id === 0).state;
    await r2.load(json);
    assert.deepEqual(r2.modules.get(0).state, { songName: '', creator: '', comment: '' });
    r.destroy();
    r2.destroy();
}

// ---- passing MIDI and modulation out of a Patch through its Output ----
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const capture = (e) => { const log = []; e.inst.node.port.postMessage = (m) => log.push(m); return log; };
    const flush = () => new Promise((res) => setTimeout(res, 20)); // MULTIMIDI schedules on the audio clock
    const pm = await r.addModule('PATCH');
    const ip = pm.inst.patch;
    const osc = await r.addModule('OSC');
    const flt = await r.addModule('FILTER');
    const ko = kernel(osc.inst.node);
    const log = capture(osc);

    // top level: no outside, a MULTIMIDI cannot go into the Output; a Patch sending nothing out cannot
    // feed a MIDI-only module
    const topMM = await r.addModule('MULTIMIDI');
    assert.equal(r.connect(topMM.id, 0), false, 'top-level Output takes no MIDI');
    assert.equal(r.connect(pm.id, topMM.id), false, 'Patch without notes / modulation inside: no cable to a MIDI-only module');

    // MIDI: MULTIMIDI -> Output inside; the Patch module plays the OSC outside
    const imm = await ip.addModule('MULTIMIDI', { values: { transpose: 12 } });
    assert.ok(ip.connect(imm.id, 0), 'MULTIMIDI -> Output inside a Patch');
    assert.ok(pm.inst.outSignals().midi && !pm.inst.outSignals().mod);
    assert.ok(r.connect(pm.id, osc.id), 'Patch -> OSC carries the notes');
    assert.ok(r.signals(pm, osc).midi && r.signals(pm, osc).audio);
    assert.ok(r.hasMidiInput(osc.id), 'the OSC is now fed by a MIDI cable');
    pm.inst.noteOn(900, 60, 0.8);
    await flush();
    const on = log.find((m) => m.type === 'noteOn');
    assert.ok(on, 'note passed out of the Patch');
    assert.equal(on.pitch, 72, 'through the inner MULTIMIDI (transpose +12)');
    pm.inst.noteOff(900);
    await flush();
    assert.ok(log.some((m) => m.type === 'noteOff' && m.id === on.id), 'its noteOff follows');
    // removing the outer cable ends notes still sounding through it
    pm.inst.noteOn(901, 62, 0.8);
    await flush();
    const on2 = log.filter((m) => m.type === 'noteOn').at(-1);
    r.disconnect(r.cables.find((c) => c.from === pm.id && c.to === osc.id));
    assert.ok(log.some((m) => m.type === 'noteOff' && m.id === on2.id), 'disconnect releases the passed-out note');
    pm.inst.noteOff(901);
    // DELAY -> Output stays an audio cable
    const idl = await ip.addModule('DELAY');
    assert.ok(ip.connect(idl.id, 0));
    assert.equal(ip.signals(idl, ip.modules.get(0)).midi, false, 'DELAY into the Output: audio only');
    ip.removeModule(idl.id);
    ip.removeModule(imm.id);
    assert.equal(pm.inst.outSignals().midi, false);

    // modulation: LFO -> Output inside drives Out Controller of the modules outside
    const ilfo = await ip.addModule('LFO');
    assert.ok(ip.connect(ilfo.id, 0), 'LFO -> Output inside a Patch');
    assert.ok(pm.inst.outSignals().mod);
    assert.ok(r.connect(pm.id, osc.id), 'Patch -> OSC is now a control cable');
    assert.ok(r.signals(pm, osc).mod);
    const oc = () => ilfo.inst.params().find((p) => p.id === 'outController');
    assert.equal(oc().max, 12, 'inner Out Controller lists the outer OSC controllers');
    assert.match(oc().format(10), /Gain/);
    ip.setParam(ilfo.id, 'outController', 10); // OSC gain
    ip.setParam(ilfo.id, 'outMin', 20);
    ip.setParam(ilfo.id, 'outMax', 60);
    set(ilfo, 0.5);
    assert.equal(ko.p.gain, 0.4, 'outer OSC gain driven by the inner LFO (Out Min / Max applied)');
    assert.equal(osc.values.gain, 0.4, 'reported back as the outer controller value');
    assert.ok(r.isDriven(osc.id, 'gain'), 'the outer patch counts the controller as driven');
    assert.equal(ip.modules.get(0).values.volume, 0.8, 'the inner Output volume is not modulated');
    // a second outer target (Patch -> FILTER carries audio and modulation)
    assert.ok(r.connect(pm.id, flt.id));
    assert.ok(r.signals(pm, flt).audio && r.signals(pm, flt).mod);
    assert.match(oc().format(10), /\//, 'names of both outer modules');
    // disconnecting the inner cable gives the controller back
    ip.disconnect(ip.cables.find((c) => c.from === ilfo.id && c.to === 0));
    assert.equal(pm.inst.outSignals().mod, false);
    assert.equal(r.isDriven(osc.id, 'gain'), false);
    set(ilfo, 1);
    assert.equal(ko.p.gain, 0.4, 'no longer modulated: the gain keeps its last driven value');

    // nested: LFO -> Output in an inner Patch -> that Patch -> Output -> outer modules
    const inner = await ip.addModule('PATCH');
    const ilfo2 = await inner.inst.patch.addModule('LFO', { values: { outController: 10 } });
    assert.ok(inner.inst.patch.connect(ilfo2.id, 0));
    assert.ok(ip.connect(inner.id, 0), 'inner Patch -> Output passes its modulation on');
    assert.deepEqual([...ip.passOutControllers()], [10]);
    set(ilfo2, 1);
    assert.equal(ko.p.gain, 1, 'two levels down still drives the outer OSC');
    assert.ok(r.isDriven(osc.id, 'gain'));

    // saved and loaded: cables restored after the insides
    const copy = await PatchRuntime.create(engine, dsp.destination);
    await copy.load(r.toJSON());
    assert.equal(copy.cables.length, r.cables.length, 'all cables come back');
    copy.destroy();
    r.destroy();
}

// LFO Mode explicitly selects controller or audio output, independent of input cable order.
{
    const r = await PatchRuntime.create(engine, dsp.destination);
    const src = await r.addModule('OSC');
    const lfo = await r.addModule('LFO');
    const amp = await r.addModule('AMP');
    const adsr = await r.addModule('ADSR');
    const out = r.modules.get(0);
    const ks = kernel(src.inst.node);
    ks.process = (_i, o) => { o[0][0].fill(1); o[0][1].fill(1); return true; };
    assert.ok(r.connect(lfo.id, amp.id));
    assert.ok(r.connect(lfo.id, adsr.id));
    r.setParam(lfo.id, 'outController', 1); // AMP Amplification
    assert.deepEqual(r.signals(lfo, amp), { audio: false, midi: false, mod: true }, 'no sound in: control cable');
    assert.equal(lfo.modTargets.size, 2);
    assert.ok(r.connect(src.id, lfo.id), 'sound into the LFO');
    assert.equal(r.signals(lfo, amp).mod, true, 'incoming sound does not change controller mode');
    r.setParam(lfo.id, 'mode', 1);
    assert.deepEqual(r.signals(lfo, amp), { audio: true, midi: false, mod: false }, 'now an audio cable');
    assert.ok(lfo.inst.node.out.has(amp.inst.input));
    assert.deepEqual(r.signals(lfo, adsr), { audio: false, midi: false, mod: false }, 'ADSR takes no audio: inactive');
    assert.equal(lfo.modTargets.size, 0, 'audio mode does not modulate any controller');
    const velocity = await r.addModule('VELOCITY2CTL');
    assert.equal(r.connect(lfo.id, velocity.id), false, 'audio mode rejects targets without audio inputs');
    assert.equal(r.connect(amp.id, src.id), false, 'audio cycle into OSC is rejected');
    const fx = await r.addModule('DELAY');
    assert.ok(r.connect(amp.id, fx.id));
    assert.equal(r.connect(fx.id, lfo.id), false, 'sound back into the tremolo would loop');
    assert.ok(r.connect(lfo.id, out.id));
    assert.ok(r.connect(src.id, out.id) && r.removeModule(fx.id));
    r.disconnect(r.cables.find((c) => c.from === src.id && c.to === out.id));
    r.setParam(lfo.id, 'outMin', 50);
    r.setParam(lfo.id, 'outMax', 50);
    render(2);
    const g = graph.nodes.get(out.inst.input.h);
    assert.ok(g.srcs.includes(graph.nodes.get(lfo.inst.node.h)), 'the Output gets the tremolo sound');
    assert.ok(Math.abs(graph.nodes.get(lfo.inst.node.h).outs[0][0][64] - 0.5) < 1e-6, 'at 50 % volume');
    assert.ok(!g.silent && g.outs[0][0][64] > 0, 'and plays it');
    // Saved cable order does not matter; mode is restored before the cables.
    const json = r.toJSON();
    json.cables.reverse();
    const copy = await PatchRuntime.create(engine, dsp.destination);
    await copy.load(json);
    const [cl, ca] = [lfo.id, amp.id].map((id) => copy.modules.get(id));
    assert.equal(copy.signals(cl, ca).audio, true);
    assert.ok(cl.inst.node.out.has(ca.inst.input));
    assert.ok(!('audio' in json.cables[0]), 'nothing extra saved');
    // Removing the input leaves audio cables intact, silent, and without controller modulation.
    r.disconnect(r.cables.find((c) => c.from === src.id && c.to === lfo.id));
    assert.equal(r.signals(lfo, amp).audio, true);
    assert.ok(lfo.inst.node.out.has(amp.inst.input));
    assert.equal(lfo.modTargets.size, 0);
    render(1);
    assert.ok(graph.nodes.get(out.inst.input.h).silent, 'missing audio input is silent');
    r.setParam(lfo.id, 'mode', 0);
    assert.equal(r.signals(lfo, amp).mod, true);
    assert.ok(!lfo.inst.node.out.has(amp.inst.input));
    assert.equal(lfo.modTargets.size, 3, 'AMP, ADSR and the Output modulated again');
    render(1);
    assert.equal(graph.nodes.get(lfo.inst.node.h).audio, false, 'the graph runs it as a plain modulator again');
    copy.destroy();
    r.destroy();
}

// Audio mode is established before any input exists, including cascaded LFO effects.
{
    const { dsp: audio, graph: g, kernel: getKernel, render: tick } = dspTestHost();
    let routingChanges = 0;
    const r = await PatchRuntime.create({
        ctx, dsp: audio, onRoutingChange: () => routingChanges++,
    }, audio.destination);
    const pan = await r.addModule('LFO', { values: { mode: 2, amp: 0 } });
    const amp = await r.addModule('LFO', { values: { mode: 1, amp: 0 } });
    assert.ok(r.connect(pan.id, amp.id));
    assert.ok(r.connect(amp.id, 0));
    assert.equal(r.signals(pan, amp).audio, true, 'audio cable without an incoming source');
    assert.equal(r.signals(amp, r.modules.get(0)).mod, false);
    tick();
    assert.ok(g.nodes.get(amp.ctl.h).silent, 'no input means silence, not a control wave');
    const src = await r.addModule('OSC');
    getKernel(src.ctl).process = (_i, o) => { o[0][0].fill(1); o[0][1].fill(0.5); return true; };
    assert.ok(r.connect(src.id, pan.id));
    tick();
    let [L, R] = g.nodes.get(amp.ctl.h).outs[0];
    assert.equal(L[64], 0.5);
    assert.equal(R[64], 0.25, 'centered panning preserves stereo before amplitude modulation');
    r.setParam(pan.id, 'outMin', 100);
    r.setParam(pan.id, 'outMax', 100);
    tick();
    [L, R] = g.nodes.get(amp.ctl.h).outs[0];
    assert.equal(L[64], 0);
    assert.equal(R[64], 0.25, 'right pan reaches downstream audio effect');
    // Mode can be modulated using controller number 10, and cable display is notified.
    const ctl = await r.addModule('VELOCITY2CTL', { values: { outController: 10, noteOffAction: 1 } });
    assert.ok(r.connect(ctl.id, pan.id));
    ctl.inst.noteOn(1, 60, 1);
    tick(2);
    assert.equal(pan.values.mode, 2);
    ctl.inst.noteOff(1);
    tick(2);
    assert.equal(pan.values.mode, 0);
    assert.equal(r.signals(pan, amp).mod, true, 'modulating MODE reroutes the cable');
    assert.ok(routingChanges > 0, 'driven mode changes notify cable display');
    assert.equal(g.nodes.get(pan.ctl.h).audio, false, 'controller mode ignores connected audio');
    ctl.inst.noteOn(2, 60, 1);
    tick(2);
    assert.equal(r.signals(pan, amp).audio, true);
    assert.equal(g.nodes.get(pan.ctl.h).audio, true);
    assert.equal(pan.modTargets.size, 0, 'audio mode has no remaining controller routes');
    const copy = await PatchRuntime.create({ ctx, dsp: audio }, audio.destination);
    await copy.load(r.toJSON());
    assert.equal(copy.modules.get(pan.id).values.mode, 2);
    assert.equal(copy.modules.get(amp.id).values.mode, 1);
    assert.equal(copy.signals(copy.modules.get(pan.id), copy.modules.get(amp.id)).audio, true);
    copy.destroy();
    r.destroy();
}

// Mode switches cannot turn an existing control cycle into an audio loop.
{
    const { dsp: audio } = dspTestHost();
    const r = await PatchRuntime.create({ ctx, dsp: audio }, audio.destination);
    const a = await r.addModule('LFO');
    const b = await r.addModule('LFO');
    assert.ok(r.connect(a.id, b.id));
    assert.ok(r.connect(b.id, a.id));
    r.setParam(a.id, 'mode', 1);
    r.setParam(b.id, 'mode', 2);
    assert.equal(r.audioLinks.size, 1, 'one cycle-closing cable stays inactive');
    const inactive = r.cables.find(c => !r.audioLinks.has(c));
    assert.deepEqual(r.signals(r.modules.get(inactive.from), r.modules.get(inactive.to)),
        { audio: false, midi: false, mod: false }, 'never falls back to controller modulation');
    r.setParam(a.id, 'mode', 0);
    r.setParam(b.id, 'mode', 0);
    assert.equal(r.audioLinks.size, 0);
    assert.equal(r.signals(a, b).mod, true);
    assert.equal(r.signals(b, a).mod, true);
    r.destroy();
}

// Nested Patch inputs and outputs follow the inner LFO's explicit Mode.
{
    const { dsp: audio } = dspTestHost();
    const r = await PatchRuntime.create({ ctx, dsp: audio }, audio.destination);
    const folder = await r.addModule('PATCH');
    const inner = folder.inst.patch;
    const lfo = await inner.addModule('LFO');
    assert.ok(inner.connect(lfo.id, 0));
    assert.equal(folder.inst.outSignals().mod, true);
    assert.ok(!folder.inst.input.out.has(lfo.inst.input), 'controller mode ignores Patch audio input');
    inner.setParam(lfo.id, 'mode', 1);
    assert.ok(folder.inst.input.out.has(lfo.inst.input), 'Amp mode receives Patch audio input');
    assert.deepEqual(folder.inst.outSignals(), { audio: true, midi: false, mod: false });
    inner.setParam(lfo.id, 'mode', 2);
    assert.ok(folder.inst.input.out.has(lfo.inst.input), 'Panning mode keeps the input');
    inner.setParam(lfo.id, 'mode', 0);
    assert.ok(!folder.inst.input.out.has(lfo.inst.input));
    assert.equal(folder.inst.outSignals().mod, true);
    r.destroy();
}

console.log('all patch tests passed');
