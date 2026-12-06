import assert from 'node:assert/strict';
import { confirmDialog, infoDialog } from '../src/dialogs.js';
import { exitToOS, restartApp } from '../src/exit.js';
import { createPersistence } from '../src/persist.js';

class Dialog extends EventTarget {
    open = false;
    showModal() { assert.equal(this.open, false); this.open = true; }
    close(value = '') { this.open = false; this.returnValue = value; this.dispatchEvent(new Event('close')); }
}
const dialog = new Dialog();
const elements = new Map(['confirm-title', 'confirm-text', 'confirm-ok', 'confirm-cancel'].map((id) => [id, { textContent: '', focus() {} }]));
elements.set('confirm-dialog', dialog);
globalThis.document = { getElementById: (id) => elements.get(id) };
let closes = 0;
globalThis.window = { closed: false, close() { closes++; this.closed = true; } };
const messages = [];
const notify = (message) => messages.push(message);
let saves = 0;
const persist = { async flush() { saves++; return { local: true, disk: true }; } };
const key = (value, repeat = false) => {
    const e = new Event('keydown', { cancelable: true });
    Object.assign(e, { key: value, repeat });
    dialog.dispatchEvent(e);
    return e;
};

{
    let restarts = 0;
    window.modsynthExit = { restart: async () => { assert.equal(saves, 1); restarts++; } };
    const cancelled = restartApp(persist, notify);
    assert.equal(elements.get('confirm-title').textContent, 'Restart PHILSYNTH?');
    dialog.close('cancel');
    await cancelled;
    assert.equal(saves, 0, 'declining restart does not autosave or restart');
    assert.equal(restarts, 0);
    const failed = restartApp({ flush: async () => ({ local: false, disk: false }) }, notify);
    dialog.close('ok');
    await failed;
    assert.equal(restarts, 0, 'failed autosave prevents restart');
    assert.match(messages.pop(), /autosave failed/);
    const done = restartApp(persist, notify);
    dialog.close('ok');
    await done;
    assert.equal(restarts, 1, 'desktop restart follows successful autosave');
    delete window.modsynthExit;
    saves = 0;
}
{
    let reloads = 0;
    window.location = { reload() { reloads++; } };
    const done = restartApp(persist, notify);
    assert.equal(elements.get('confirm-title').textContent, 'Reload PHILSYNTH?');
    dialog.close('ok');
    await done;
    assert.equal(saves, 1);
    assert.equal(reloads, 1, 'browser reload follows successful autosave');
    delete window.location;
    saves = 0;
}

{
    let confirmed = 0;
    window.modsynthExit = { confirm() { assert.equal(saves, 1, 'autosave finishes before native approval'); confirmed++; } };
    const done = exitToOS(persist, notify);
    dialog.close('ok');
    await done;
    assert.equal(confirmed, 1);
    assert.equal(closes, 0, 'native approval replaces direct window.close');
    delete window.modsynthExit;
    saves = 0;
}
{
    let confirmed = 0;
    window.modsynthExit = { confirm() { confirmed++; } };
    await exitToOS(persist, notify, { ask: false });
    assert.equal(dialog.open, false, 'window close / Cmd+Q quits without the Exit to OS? question');
    assert.equal(saves, 1, 'and still autosaves first');
    assert.equal(confirmed, 1);
    await exitToOS({ flush: async () => ({ local: false, disk: false }) }, notify, { ask: false });
    assert.equal(confirmed, 1, 'a failed autosave still keeps the app open');
    assert.match(messages.pop(), /autosave failed/);
    delete window.modsynthExit;
    saves = 0;
}
{
    const done = exitToOS(persist, notify);
    assert.equal(key('Escape', true).defaultPrevented, true);
    assert.equal(dialog.open, true, 'held Escape must not dismiss the newly opened prompt');
    assert.equal(key('Escape').defaultPrevented, true);
    await done;
    assert.equal(saves, 0, 'Escape means No');
    assert.equal(closes, 0);
    assert.equal(key('Enter').defaultPrevented, false, 'exit key handler is removed after cancellation');
}
{
    const done = exitToOS(persist, notify);
    assert.equal(key('Enter', true).defaultPrevented, true);
    assert.equal(dialog.open, true, 'held Enter cannot confirm accidentally');
    assert.equal(key('Enter').defaultPrevented, true);
    await done;
    assert.equal(saves, 1, 'Enter means Yes and autosaves');
    assert.equal(closes, 1);
    assert.equal(key('Enter').defaultPrevented, false, 'exit handler is removed after confirmation');
    saves = 0;
    closes = 0;
    window.closed = false;
}

for (const cancel of ['cancel', '']) {
    const done = exitToOS(persist, notify);
    assert.equal(elements.get('confirm-title').textContent, 'Exit to OS?');
    assert.equal(elements.get('confirm-ok').textContent, 'Yes');
    assert.equal(elements.get('confirm-cancel').textContent, 'No');
    await exitToOS(persist, notify); // repeated requests must not reopen an active dialog
    dialog.close(cancel);
    await done;
    assert.equal(saves, 0);
    assert.equal(closes, 0);
}
{
    let finishSave;
    const done = exitToOS({ flush: () => new Promise((resolve) => { finishSave = resolve; }) }, notify);
    dialog.close('ok');
    await new Promise((resolve) => setTimeout(resolve));
    assert.equal(closes, 0, 'waits for autosave');
    await exitToOS(persist, notify);
    assert.equal(dialog.open, false, 'no second exit prompt while saving');
    finishSave({ local: true, disk: false });
    await done;
    assert.equal(closes, 1, 'browser storage is sufficient when no disk server exists');
    assert.deepEqual(messages, []);
}
{
    const done = exitToOS({ flush: async () => ({ local: false, disk: false }) }, notify);
    dialog.close('ok');
    await done;
    assert.equal(closes, 1, 'failed autosave prevents closing');
    assert.match(messages.pop(), /autosave failed/);
}
{
    window.closed = false;
    window.close = () => { closes++; };
    const done = exitToOS(persist, notify);
    dialog.close('ok');
    await done;
    assert.match(messages.pop(), /Close the tab or window manually/, 'blocked browser close is explained');
}
{
    const done = confirmDialog('Other confirmation');
    assert.equal(elements.get('confirm-ok').textContent, 'OK');
    assert.equal(elements.get('confirm-cancel').textContent, 'Cancel', 'existing dialogs retain their default labels');
    dialog.close('cancel');
    assert.equal(await done, false);
}

for (const result of ['ok', '']) {
    const done = infoDialog('Only one multiple-instance PATCH is allowed along each nesting path.', { title: 'Cannot paste modules' });
    assert.equal(dialog.open, true, 'information is presented in a modal dialog');
    assert.equal(elements.get('confirm-title').textContent, 'Cannot paste modules');
    assert.match(elements.get('confirm-text').textContent, /nesting path/);
    assert.equal(elements.get('confirm-ok').textContent, 'OK');
    assert.equal(elements.get('confirm-cancel').hidden, true, 'information dialog has only an OK button');
    dialog.close(result);
    await done;
    assert.equal(elements.get('confirm-cancel').hidden, false, 'Cancel is restored after OK or Escape');
    const confirmation = confirmDialog('Still a confirmation');
    assert.equal(elements.get('confirm-cancel').hidden, false);
    dialog.close('cancel');
    assert.equal(await confirmation, false);
}

async function expectErrors(expected, action) {
    const original = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args.map(value => value instanceof Error ? value.message : value));
    try {
        const result = await action();
        assert.deepEqual(errors, expected);
        return result;
    } finally {
        console.error = original;
    }
}

// The real persistence layer reports its save outcome without changing notifications.
for (const local of [false, true]) for (const disk of [false, true]) {
    globalThis.localStorage = { setItem() { if (!local) throw new Error('Storage unavailable'); } };
    globalThis.fetch = async () => ({ ok: disk, status: disk ? 200 : 500, headers: new Headers({ 'X-ModSynth-Server': '1' }) }); // as server.mjs answers
    let notification;
    const p = createPersistence({ getState: () => ({ format: 'modsynth' }), onSaved: (r) => { notification = r; } });
    const expected = [];
    if (!local) expected.push(['Browser autosave failed:', 'Storage unavailable']);
    if (!disk) expected.push(['Disk autosave failed (500)']);
    const result = await expectErrors(expected, () => p.flush());
    assert.deepEqual(result, { local, disk, at: result.at });
    assert.deepEqual(result, notification);
}

{
    const stored = new Map();
    const media = new Map();
    const uploaded = new Map();
    const calls = [];
    const mediaStore = {
        async save(samples) {
            for (const [id, sample] of Object.entries(samples)) if (!media.has(id)) media.set(id, sample);
        },
        async load(ids) {
            return Object.fromEntries(ids.map(id => {
                if (!media.has(id)) throw new Error(`Missing media: ${id}`);
                return [id, media.get(id)];
            }));
        },
    };
    globalThis.localStorage = {
        setItem(key, value) { stored.set(key, value); },
        getItem(key) { return stored.get(key) ?? null; },
    };
    let diskState = null;
    globalThis.fetch = async (url, options = {}) => {
        const headers = new Headers({ 'X-ModSynth-Server': '1' });
        const id = url.startsWith('api/autosave/samples/') ? decodeURIComponent(url.slice('api/autosave/samples/'.length)) : null;
        calls.push({ url, method: options.method ?? 'GET', body: options.body });
        if (options.method === 'PUT') {
            if (id) uploaded.set(id, JSON.parse(options.body));
            else diskState = JSON.parse(options.body);
            return { ok: true, headers };
        }
        return { ok: !!(id ? uploaded.has(id) : diskState), status: 404, headers, json: async () => id ? uploaded.get(id) : diskState };
    };
    const image = { kind: 'image', width: 1800, height: 1200, data: 'AQID'.repeat(1800 * 1200) };
    const sample = { rate: 48000, channels: 1, length: 1, data: 'AAA=' };
    let state = { format: 'philsynth', patch: { modules: [] }, song: { clips: [] }, samples: { image } };
    const p = createPersistence({ getState: () => state, mediaStore });
    assert.deepEqual(await p.flush(), { local: true, disk: true, at: diskState.savedAt });
    state = { ...state, controller: 0.75 };
    await p.flush();
    assert.equal(calls.filter(call => call.method === 'PUT' && call.url.includes('/samples/')).length, 1, 'unchanged images upload only once');
    const compact = JSON.parse(stored.get('modsynth:autosave'));
    assert.equal(compact.samples, undefined, 'browser-storage updates omit media payloads');
    assert.deepEqual(compact.sampleRefs, ['image']);
    assert.equal(compact.controller, 0.75);
    assert.ok(stored.get('modsynth:autosave').length < 1024, 'an 8.6 MB image still produces a sub-1 KB controller snapshot');
    assert.ok(calls.filter(call => call.method === 'PUT' && call.url === 'api/autosave').every(call => call.body.length < 1024), 'disk model writes also exclude the 8.6 MB payload');
    p.start();
    state = { ...state, controller: 0.9 };
    p.schedule();
    p.flushNow();
    assert.equal(JSON.parse(stored.get('modsynth:autosave')).controller, 0.9, 'page unload synchronously saves controller values once media is persisted');
    await p.flush();
    const { copies } = await createPersistence({ getState: () => state, mediaStore }).loadAll();
    assert.equal(copies.length, 2);
    for (const { state: restored } of copies) {
        assert.deepEqual(restored.samples, { image }, 'both browser and disk copies restore media');
        assert.equal(restored.controller, 0.9);
        assert.equal(restored.sampleRefs, undefined);
    }
    state = { ...state, samples: { image, sample } };
    await p.flush();
    assert.equal(calls.filter(call => call.method === 'PUT' && call.url.includes('/samples/')).length, 2, 'new media is stored before the model update');
    assert.deepEqual(diskState.sampleRefs, ['image', 'sample']);
    stored.set('modsynth:autosave', JSON.stringify(state));
    diskState = state;
    const legacy = await createPersistence({ getState: () => state, mediaStore }).loadAll();
    assert.equal(legacy.copies.length, 2);
    for (const copy of legacy.copies) assert.deepEqual(copy.state.samples, { image, sample }, 'legacy inline autosaves remain readable');
    const failing = createPersistence({
        getState: () => state,
        mediaStore: { ...mediaStore, save: async () => { throw new Error('Media storage unavailable'); } },
    });
    const previous = stored.get('modsynth:autosave');
    const failed = await expectErrors([['Browser autosave failed:', 'Media storage unavailable']], () => failing.flush());
    assert.equal(failed.local, false, 'failed media persistence cannot report a successful browser autosave');
    assert.equal(stored.get('modsynth:autosave'), previous, 'failed media persistence keeps the previous autosave intact');
}
console.log('exit confirmation tests passed');
