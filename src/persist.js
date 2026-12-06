// Autosave: model changes go to localStorage and projects/autosave.json (server.mjs).
// Immutable media is stored once in IndexedDB and disk sidecars. On boot the newest copy wins.
// Static hosts (GitHub Pages) have no API: only responses marked by server.mjs count as a disk.
import { isProject } from './fileformat.js';
import { createAutosaveMedia } from './autosavemedia.js';
const LS_KEY = 'modsynth:autosave';
// relative: the app may live in a subfolder (https://user.github.io/REPO/)
const API = 'api/autosave';
const SERVER_HEADER = 'X-ModSynth-Server';
let serverFound = false;
const DEBOUNCE_MS = 300;

export function createPersistence({ getState, onSaved, mediaStore = createAutosaveMedia() }) {
    let timer = null;
    let paused = 1; // starts paused: nothing is written until the saved project has been restored
    let disk = null; // null = unknown, true = server reachable, false = no server
    const diskSamples = new Set();
    const localSamples = new Set();
    let writes = Promise.resolve();
    let revision = 0;
    let localRevision = 0;

    function snapshot() {
        const { samples = {}, sampleRefs: _refs, ...model } = getState();
        const ids = Object.keys(samples);
        const state = { ...model, ...(ids.length ? { sampleRefs: ids } : {}), savedAt: Date.now() };
        return { samples, state, json: JSON.stringify(state), revision: ++revision };
    }

    function putLocal(saved) {
        if (saved.revision < localRevision) return;
        localStorage.setItem(LS_KEY, saved.json);
        localRevision = saved.revision;
    }

    async function putDisk(json, samples) {
        if (disk === false) return false;
        try {
            for (const [id, sample] of Object.entries(samples)) {
                if (diskSamples.has(id)) continue;
                const res = await fetch(`${API}/samples/${encodeURIComponent(id)}`, {
                    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sample),
                });
                if (res.headers.get(SERVER_HEADER) !== '1') disk = false;
                if (!res.ok || disk === false) throw new Error(`Autosave media write failed (${res.status}): ${id}`);
                diskSamples.add(id);
            }
            const res = await fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: json, keepalive: json.length < 60000 });
            disk = res.headers.get(SERVER_HEADER) === '1';
            if (!res.ok || !disk) console.error(`Disk autosave failed (${res.status})`);
            return res.ok && disk;
        } catch (err) {
            console.error('Disk autosave failed:', err);
            return false;
        }
    }

    async function flush() {
        clearTimeout(timer);
        timer = null;
        const saved = snapshot();
        const { samples, state, json } = saved;
        const save = async () => {
            let local = true;
            try {
                await mediaStore.save(samples);
                for (const id of Object.keys(samples)) localSamples.add(id);
                putLocal(saved);
            } catch (err) {
                console.error('Browser autosave failed:', err);
                local = false;
            }
            const diskSaved = await putDisk(json, samples);
            const result = { local, disk: diskSaved, at: state.savedAt };
            onSaved?.(result);
            return result;
        };
        const pending = writes.then(save, save);
        writes = pending;
        return pending;
    }

    async function restoreMedia(state, source) {
        if (!isProject(state) || state.sampleRefs === undefined) return state;
        if (!Array.isArray(state.sampleRefs) || state.sampleRefs.some(id => typeof id !== 'string')) {
            throw new Error('Invalid autosave media references');
        }
        let samples;
        if (source === 'browser') {
            samples = await mediaStore.load(state.sampleRefs);
            for (const id of state.sampleRefs) localSamples.add(id);
        } else {
            samples = Object.create(null);
            for (const id of state.sampleRefs) {
                const res = await fetch(`${API}/samples/${encodeURIComponent(id)}`, { cache: 'no-store' });
                if (!res.ok || res.headers.get(SERVER_HEADER) !== '1') throw new Error(`Autosave media read failed (${res.status}): ${id}`);
                samples[id] = await res.json();
                diskSamples.add(id);
            }
        }
        const { sampleRefs: _refs, ...model } = state;
        return { ...model, samples: { ...state.samples, ...samples } };
    }

    return {
        schedule() {
            if (paused) return;
            clearTimeout(timer);
            timer = setTimeout(() => flush().catch(err => console.error('Autosave failed:', err)), DEBOUNCE_MS);
        },
        flush,
        // write pending changes synchronously (localStorage) + best-effort to disk, e.g. before a reload
        flushNow() {
            if (!timer) return;
            try {
                const saved = snapshot();
                if (Object.keys(saved.samples).every(id => localSamples.has(id))) putLocal(saved);
                else console.warn('Autosave media is still pending; keeping the last complete browser autosave until it is stored');
            } catch (err) {
                console.error('Browser autosave failed:', err);
            }
            flush().catch(err => console.error('Autosave failed:', err));
        },
        async pause(fn) {
            paused++;
            try { return await fn(); } finally { paused--; }
        },
        start() {
            if (paused > 0) paused--;
        },
        // Saved copies, newest first: [{ state, source: 'disk' | 'browser' }]
        async loadAll() {
            let local = null;
            let server = null;
            try { local = await restoreMedia(JSON.parse(localStorage.getItem(LS_KEY)), 'browser'); }
            catch (err) { console.error('Could not restore browser autosave:', err); }
            try {
                const res = await fetch(API, { cache: 'no-store' });
                disk = res.headers.get(SERVER_HEADER) === '1' && (res.ok || res.status === 404);
                serverFound = disk;
                if (disk && res.ok) server = await restoreMedia(await res.json(), 'disk');
            } catch (err) {
                console.error('Could not restore disk autosave:', err);
                if (disk === null) disk = false;
            }
            const copies = [{ state: server, source: 'disk' }, { state: local, source: 'browser' }]
                .filter((c) => isProject(c.state))
                .sort((a, b) => (b.state.savedAt ?? 0) - (a.state.savedAt ?? 0));
            return { copies, disk: disk === true };
        },
        // Keep an unreadable autosave around so it is not silently overwritten.
        keepBroken(state) {
            try { localStorage.setItem(`${LS_KEY}:broken`, JSON.stringify(state)); } catch { /* full */ }
        },
        get diskAvailable() { return disk === true; },
    };
}

// Live reload from server.mjs: CSS is hot-swapped, everything else reloads the page.
// Call after loadAll(): without server.mjs (static hosting) nothing is requested.
export function connectLiveReload(beforeReload) {
    if (!window.EventSource || !serverFound) return;
    const es = new EventSource('api/live');
    let opened = false;
    es.addEventListener('open', () => (opened = true));
    es.addEventListener('error', () => { if (!opened) es.close(); }); // no live server: stop retrying
    es.addEventListener('reload', () => {
        beforeReload();
        location.reload();
    });
    es.addEventListener('css', () => {
        for (const link of document.querySelectorAll('link[rel=stylesheet]')) {
            const url = new URL(link.href);
            url.searchParams.set('v', Date.now());
            link.href = url.href;
        }
    });
}
