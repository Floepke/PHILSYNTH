// Immutable sample-pool entries are stored once, outside the frequently updated autosave JSON.
export function createAutosaveMedia() {
    let database = null;
    const saved = new Set();
    const open = () => (database ??= new Promise((resolve, reject) => {
        const request = indexedDB.open('modsynth-autosave-media', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('samples');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    }).catch(error => { database = null; throw error; }));
    return {
        async save(samples) {
            const entries = Object.entries(samples).filter(([id]) => !saved.has(id));
            if (!entries.length) return;
            const db = await open();
            await new Promise((resolve, reject) => {
                const transaction = db.transaction('samples', 'readwrite');
                const store = transaction.objectStore('samples');
                for (const [id, sample] of entries) {
                    const request = store.getKey(id);
                    request.onsuccess = () => {
                        if (request.result === undefined) store.add(sample, id);
                    };
                }
                transaction.oncomplete = resolve;
                transaction.onabort = () => reject(transaction.error ?? new Error('Autosave media write aborted'));
            });
            for (const [id] of entries) saved.add(id);
        },
        async load(ids) {
            if (!ids.length) return {};
            const db = await open();
            const samples = Object.create(null);
            await new Promise((resolve, reject) => {
                const transaction = db.transaction('samples', 'readonly');
                const store = transaction.objectStore('samples');
                let missing = null;
                for (const id of ids) {
                    const request = store.get(id);
                    request.onsuccess = () => {
                        if (request.result === undefined) missing ??= id;
                        else samples[id] = request.result;
                    };
                }
                transaction.oncomplete = () => missing === null
                    ? resolve()
                    : reject(new Error(`Autosave media missing: ${missing}`));
                transaction.onabort = () => reject(transaction.error ?? new Error('Autosave media read aborted'));
            });
            for (const id of ids) saved.add(id);
            return samples;
        },
    };
}
