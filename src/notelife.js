// Keep the original MIDI destinations until every receiving voice has finished.
export class NoteLife {
    constructor(onFinish = () => {}) {
        this.onFinish = onFinish;
        this.listeners = new Set();
        this.targets = new Map();
        this.finished = false;
        this.starting = false;
    }

    onNoteEnd(fn) {
        if (this.finished) { fn(); return () => {}; }
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    start(targets, id) {
        this.starting = true;
        for (const target of targets) this.targets.set(target, null);
        for (const target of targets) {
            if (!target.onNoteEnd) continue;
            const stop = target.onNoteEnd(id, () => this.remove(target));
            if (this.targets.has(target)) this.targets.set(target, stop);
            else stop();
        }
        this.starting = false;
        if (!this.targets.size) this.finish();
    }

    release() {
        for (const [target, stop] of this.targets) if (!stop) this.remove(target);
    }

    remove(target) {
        if (!this.targets.has(target)) return;
        const stop = this.targets.get(target);
        this.targets.delete(target);
        stop?.();
        if (!this.starting && !this.targets.size) this.finish();
    }

    finish() {
        if (this.finished) return;
        this.finished = true;
        for (const stop of this.targets.values()) stop?.();
        this.targets.clear();
        this.onFinish();
        for (const fn of this.listeners) fn();
        this.listeners.clear();
    }
}
