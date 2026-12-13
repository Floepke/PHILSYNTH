// Run: xvfb-run -a node_modules/.bin/electron test/history-ui.test.mjs
// Add --timestamps-only to check project timestamps without the existing history/ruler cases.
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { readFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
app.whenReady().then(async () => {
    let server;
    let win;
    try {
        const index = (await readFile(resolve(root, 'index.html'), 'utf8'))
            .replace('<script type="module" src="src/main.js"></script>', `<script type="module">
        import { Engine } from '/src/engine.js';
        import { PatchRuntime } from '/src/patch.js';
        import { dspTestHost } from '/test/dsphost.mjs';
        Engine.prototype.init = async function () {
          this.ctx = { currentTime: 0, state: 'running' };
          this.dsp = dspTestHost().dsp;
          this.root = await PatchRuntime.create(this, this.dsp.destination);
        };
        Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => Object.assign(new EventTarget(), { inputs: new Map() }) });
        window.showOpenFilePicker = window.showSaveFilePicker = undefined;
        await import('/src/main.js');
      </script>`);
        server = http.createServer(async (req, res) => {
            try {
                const path = resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
                if (path !== root && !path.startsWith(root + sep)) throw new Error('Invalid path');
                let body = path === root ? index : await readFile(path);
                if (path === resolve(root, 'src/main.js')) body += '\nwindow.historyTest = { engine, undoHistory, seq, projectFile, persist, select, newFile };\n';
                res.writeHead(200, { 'Content-Type': /\.(m?js)$/.test(path) ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' });
                res.end(body);
            } catch {
                res.writeHead(404);
                res.end();
            }
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
        win.webContents.on('console-message', (event) => {
            if (event.level === 'error') console.error(event.message);
        });
        await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
        const run = (code) => win.webContents.executeJavaScript(code);
        for (let i = 0; !(await run('!!window.historyTest')); i++) {
            if (i > 100) throw new Error('Application did not initialize');
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const timestamps = await run(`(async () => {
      const { engine, undoHistory, projectFile, persist, select, newFile } = window.historyTest;
      const { readStreamedProjectArchive } = await import('/src/projectarchive.js');
      const createURL = URL.createObjectURL;
      URL.createObjectURL = blob => { window.timestampArchive = blob; return createURL(blob); };
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { if (!this.download.endsWith('.phproject')) click.call(this); };
      const facts = () => Object.fromEntries([...document.querySelectorAll('.out-facts dt')]
        .map(dt => [dt.textContent, dt.nextElementSibling.textContent]));
      select({ kind: 'module', entry: engine.root.modules.get(0) });
      const createdAt = engine.createdAt;
      const initial = facts();
      engine.root.setState(0, { comment: 'Timestamp edit' });
      undoHistory.record();
      undoHistory.flush();
      await projectFile.save();
      const first = engine.modifiedAt;
      const savedFacts = facts();
      const manifest = (await readStreamedProjectArchive(window.timestampArchive)).data;
      const clean = !projectFile.isDirty();
      await persist.flush();
      const autosave = JSON.parse(localStorage.getItem('modsynth:autosave'));
      await undoHistory.travel(-1);
      const afterUndo = engine.modifiedAt;
      const undoComment = engine.root.modules.get(0).state.comment;
      await undoHistory.travel(1);
      const afterRedo = engine.modifiedAt;
      await new Promise(resolve => setTimeout(resolve, 2));
      await projectFile.saveAs();
      const second = engine.modifiedAt;
      await new Promise(resolve => setTimeout(resolve, 2));
      const beforeNew = Date.now();
      await newFile();
      select({ kind: 'module', entry: engine.root.modules.get(0) });
      const newProject = { createdAt: engine.createdAt, modifiedAt: engine.modifiedAt, before: beforeNew,
        after: Date.now(), facts: facts(), expectedCreation: new Date(engine.createdAt).toLocaleString() };
      return { createdAt, first, second, initial, savedFacts, clean, manifest: {
        createdAt: manifest.createdAt, modifiedAt: manifest.modifiedAt },
        autosave: { createdAt: autosave.createdAt, modifiedAt: autosave.modifiedAt },
        afterUndo, afterRedo, undoComment, newProject,
        expectedCreation: new Date(createdAt).toLocaleString(), expectedModified: new Date(first).toLocaleString() };
    })().catch(error => { console.error(error.stack); throw error; })`);
        assert.equal(timestamps.initial['Creation Timestamp'], timestamps.expectedCreation);
        assert.equal(timestamps.initial['Modified Timestamp'], '—', 'new projects have no manual save yet');
        assert.equal(timestamps.savedFacts['Modified Timestamp'], timestamps.expectedModified, 'OUTPUT facts refresh immediately after save');
        assert.equal(timestamps.savedFacts['Creation Timestamp'], timestamps.expectedCreation);
        assert.deepEqual(timestamps.manifest, { createdAt: timestamps.createdAt, modifiedAt: timestamps.first });
        assert.deepEqual(timestamps.autosave, timestamps.manifest, 'autosave preserves both timestamps');
        assert.equal(timestamps.clean, true, 'manual save leaves the document clean');
        assert.equal(timestamps.undoComment, '', 'undo restores the edit made before save');
        assert.equal(timestamps.afterUndo, timestamps.first, 'undo does not roll back the manual save timestamp');
        assert.equal(timestamps.afterRedo, timestamps.first, 'redo does not roll back the manual save timestamp');
        assert.notEqual(timestamps.second, timestamps.first, 'Save As refreshes the timestamp');
        assert.ok(Date.parse(timestamps.newProject.createdAt) >= timestamps.newProject.before &&
            Date.parse(timestamps.newProject.createdAt) <= timestamps.newProject.after, 'New captures its own creation time');
        assert.notEqual(timestamps.newProject.createdAt, timestamps.createdAt, 'New does not inherit the previous creation date');
        assert.equal(timestamps.newProject.modifiedAt, null, 'New does not inherit the previous save timestamp');
        assert.equal(timestamps.newProject.facts['Creation Timestamp'], timestamps.newProject.expectedCreation);
        assert.equal(timestamps.newProject.facts['Modified Timestamp'], '—');
        console.log('project timestamp UI tests passed');
        if (process.argv.includes('--timestamps-only')) return;
        await run(`(async () => {
      const { addClip, emptySong } = await import('/src/song.js');
      const { engine, seq, undoHistory } = window.historyTest;
      engine.song = emptySong();
      const osc = await engine.root.addModule('OSC');
      const clip = addClip(engine.song, { length: 16, target: osc.id });
      clip.notes.push({ pitch: 60, start: 0, length: 1, vel: 0.8 });
      engine.song.selected = clip.id;
      seq.reload();
      undoHistory.reset();
      window.rollKey = (key, props = {}) => {
        const cv = document.querySelector('#roll canvas');
        cv.focus();
        cv.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...props }));
      };
    })()`);
        const pitch = () => run('window.historyTest.engine.song.clips[0].notes[0].pitch');
        for (let i = 1; i <= 3; i++) {
            await run("window.rollKey('a', { ctrlKey: true }); window.rollKey('ArrowRight')");
            assert.equal(await pitch(), 60 + i);
        }
        for (let i = 2; i >= 0; i--) {
            await run("window.rollKey('z', { ctrlKey: true })");
            await new Promise((resolve) => setTimeout(resolve, 400));
            assert.equal(await pitch(), 60 + i, `undo ${3 - i} restores the previous piano-roll edit`);
            assert.equal(await run("document.getElementById('status').textContent"), 'Undo');
        }
        for (let i = 1; i <= 3; i++) {
            await run("window.rollKey('z', { ctrlKey: true, shiftKey: true })");
            await new Promise((resolve) => setTimeout(resolve, 400));
            assert.equal(await pitch(), 60 + i, `redo ${i} restores the piano-roll edit`);
        }
        await run("window.rollKey('z', { ctrlKey: true })");
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.equal(await pitch(), 62);
        await run("window.rollKey('a', { ctrlKey: true }); window.rollKey('ArrowLeft')");
        assert.equal(await pitch(), 61);
        await run("window.rollKey('y', { ctrlKey: true })");
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.equal(await pitch(), 61, 'a new edit after undo clears the redo branch');
        assert.equal(await run("document.getElementById('status').textContent"), 'Nothing to undo / redo.');
        await run("window.rollKey('z', { metaKey: true })");
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.equal(await pitch(), 62, 'Cmd+Z undoes the new branch independently');
        console.log('piano-roll history UI tests passed');
        win.show();
        await run(`(() => {
      window.modsynthFiles = {};
      window.rulerLocks = 0;
      const cv = document.querySelector('#arranger canvas');
      const request = cv.requestPointerLock.bind(cv);
      cv.requestPointerLock = () => { window.rulerLocks++; return request(); };
    })()`);
        await new Promise(resolve => setTimeout(resolve, 100));
        const rulerPoint = await run(`(() => {
      const cv = document.querySelector('#arranger canvas'), b = cv.getBoundingClientRect();
      const g = cv.getContext('2d');
      g.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
      const x0 = Math.round(14 + g.measureText('TimeLine:').width);
      const v = window.historyTest.seq.viewState().arranger;
      return { x: Math.round(b.left + x0 + 6.1 * v.ppq - v.sx), y: Math.round(b.top + 51) };
    })()`);
        for (const clickCount of [1, 2]) {
            win.webContents.sendInputEvent({ type: 'mouseDown', ...rulerPoint, button: 'left', clickCount });
            win.webContents.sendInputEvent({ type: 'mouseUp', ...rulerPoint, button: 'left', clickCount });
            await new Promise(resolve => setTimeout(resolve, 40));
        }
        assert.equal(await run('window.historyTest.engine.song.restart'), 8, 'real desktop double-click places restart at the nearest barline');
        assert.equal(await run('window.rulerLocks'), 0, 'clicks never enter pointer lock');
        console.log('desktop ruler double-click tests passed');
    } finally {
        win?.destroy();
        if (server) await new Promise((resolve) => server.close(resolve));
    }
}).then(() => app.quit()).catch((err) => { console.error(err); app.exit(1); });
