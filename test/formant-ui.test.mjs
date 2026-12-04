// Run: npm run test:formant-ui (isolated editor and audio graph; never touches autosaves).
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { readFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let server, win;
app.whenReady().then(async () => {
    try {
        const html = `<!doctype html><link rel="stylesheet" href="/style.css">
      <div id="mount" style="width:330px;margin:20px"></div>
      <script type="module">
        import def from '/src/modules/formant.js';
        import { dspTestHost } from '/test/dsphost.mjs';
        import { PatchRuntime } from '/src/patch.js';
        const T = dspTestHost();
        const patch = await PatchRuntime.create({ ctx: { currentTime: 0 }, dsp: T.dsp }, T.dsp.destination);
        const entry = await patch.addModule('FORMANT');
        let begins = 0, ends = 0;
        const history = [];
        let before;
        const api = {
          color: def.color,
          setParam: (id, value) => { patch.setParam(entry.id, id, value); view.refresh(entry.values); },
          setState: (state) => patch.setState(entry.id, state),
          beginEdit: () => { begins++; before = JSON.stringify(entry.state); },
          endEdit: () => { ends++; history.push(before); },
        };
        const view = def.view(entry, api);
        document.getElementById('mount').append(view.el);
        view.refresh(entry.values);
        window.formantTest = { entry, patch, view, history, T,
          counts: () => [begins, ends],
          undo: () => { patch.setState(entry.id, JSON.parse(history.pop())); view.refresh(entry.values); },
        };
      </script>`;
        server = http.createServer(async (req, res) => {
            try {
                const path = resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
                if (path !== root && !path.startsWith(root + sep)) throw new Error('Invalid path');
                const body = path === root ? html : await readFile(path);
                res.writeHead(200, { 'Content-Type': /\.(m?js)$/.test(path) ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' });
                res.end(body);
            } catch (err) {
                res.writeHead(404);
                res.end(err.message);
            }
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        win = new BrowserWindow({ show: false, width: 650, height: 900, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
        const errors = [];
        win.webContents.on('console-message', (event) => {
            if (event.level === 'error') errors.push(event.message);
        });
        await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
        const run = (code) => win.webContents.executeJavaScript(code);
        for (let i = 0; !(await run('!!window.formantTest')); i++) {
            if (i > 100) throw new Error('FORMANT editor did not initialize');
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const geometry = await run(`(() => {
      const r = document.querySelector('canvas').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, r: Math.min(r.width, r.height) / 2 - 22, w: r.width, h: r.height };
    })()`);
        assert.ok(Math.abs(geometry.w - geometry.h) < 1, 'map remains circular');
        const point = (x, y) => ({ x: Math.round(geometry.x + x * geometry.r), y: Math.round(geometry.y - y * geometry.r) });
        const drag = async (from, to) => {
            win.webContents.sendInputEvent({ type: 'mouseDown', ...point(...from), button: 'left', clickCount: 1 });
            await run('new Promise(resolve => setTimeout(resolve, 20))');
            win.webContents.sendInputEvent({ type: 'mouseMove', ...point(...to), modifiers: ['leftButtonDown'] });
            await run('new Promise(resolve => setTimeout(resolve, 20))');
            win.webContents.sendInputEvent({ type: 'mouseUp', ...point(...to), button: 'left', clickCount: 1 });
            await run(`new Promise((resolve, reject) => {
        const deadline = performance.now() + 2000;
        const check = () => {
          const [begins, ends] = formantTest.counts();
          if (begins === ends) resolve();
          else if (performance.now() > deadline) reject(new Error('Unclosed drag: ' + begins + '/' + ends));
          else setTimeout(check, 10);
        };
        setTimeout(check, 20);
      })`);
        };
        await drag([0, 0], [0.5, 0.25]);
        const xy = await run('[formantTest.entry.values.x, formantTest.entry.values.y]');
        assert.ok(Math.abs(xy[0] - 0.5) < 0.01 && Math.abs(xy[1] - 0.25) < 0.01, 'drag controls X/Y');
        assert.deepEqual(await run('formantTest.counts()'), [1, 1], 'one gesture is one edit');
        await run("document.querySelectorAll('.formant-tools')[1].children[0].click()");
        await drag([0, 1], [0, 0]);
        assert.ok((await run('formantTest.entry.state.points[0]')).every((v) => Math.abs(v) < 0.01), 'A moves to centre');
        assert.deepEqual(await run('[formantTest.entry.values.x, formantTest.entry.values.y]'), xy, 'editing markers leaves playback XY unchanged');
        await run("document.querySelectorAll('.formant-tools')[1].children[3].click()");
        const originalO = await run('formantTest.entry.state.points[3]');
        await drag(originalO, [0, 0]);
        const overlap = await run('formantTest.entry.state.points');
        assert.ok(overlap[0].every((v, i) => Math.abs(v - overlap[3][i]) < 0.01), 'O can overlap A');
        await drag([0, 0], [-0.3, 0]);
        const separated = await run('formantTest.entry.state.points');
        assert.ok(Math.abs(separated[3][0] + 0.3) < 0.01 && Math.abs(separated[0][0]) < 0.01, 'selected O separates from overlapping A');
        await run('formantTest.undo()');
        assert.deepEqual(await run('formantTest.entry.state.points'), overlap, 'marker edit is undoable');
        await run("document.querySelectorAll('.formant-tools')[1].children[0].click()");
        await drag([0, 0], [1.5, 1.5]);
        assert.ok(await run('Math.hypot(...formantTest.entry.state.points[0]) <= 1.000001'), 'pointer capture clamps outside drags to circle');
        await run("document.querySelectorAll('.formant-tools')[0].children[2].click()");
        assert.ok(await run('formantTest.entry.state.points.every(p => Math.abs(Math.hypot(...p) - 1) < 1e-12)'), 'reset restores border positions');
        await run("formantTest.patch.setParam(formantTest.entry.id, 'x', -1); formantTest.view.refresh(formantTest.entry.values)");
        assert.match(await run("document.querySelector('canvas').getAttribute('aria-label')"), /X -/);
        assert.match(await run("document.querySelector('.formant-readout').textContent"), /Target F1-F5:/);
        assert.deepEqual(await run('formantTest.counts().map((n, i, a) => n - a[0])'), [0, 0], 'all gestures close edit transactions');
        assert.deepEqual(errors, [], 'no renderer errors');
        console.log('formant UI tests passed');
    } catch (err) {
        console.error(err);
        process.exitCode = 1;
    } finally {
        win?.destroy();
        if (server) await new Promise((resolve) => server.close(resolve));
        app.exit(process.exitCode || 0);
    }
});
