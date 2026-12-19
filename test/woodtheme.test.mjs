// Run on Linux: xvfb-run -a node_modules/.bin/electron test/woodtheme.test.mjs
// Add --layout-only to check workspace order, dividers and toolbars without the dialog tests.
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { DEFAULT_WOOD_TINT } from '../src/woodtheme.js';
import { hexToRgb, rgbToHex } from '../src/modcolor.js';

const defaultTint = rgbToHex(...hexToRgb(DEFAULT_WOOD_TINT).map((v) => Math.min(216, Math.max(24, v))));

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
    win.webContents.on('console-message', (event) => {
        if (event.level === 'error' || event.level === 'warning') console.error(event.message);
    });
    let server;
    try {
        const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        await win.loadURL(`data:text/html,${encodeURIComponent(`<style>${css}</style>
      <div class="splitter"><span id="clock">12:00:00</span></div>
      <div class="splitter horizontal"></div>
      <div id="seq-bar"><select><option>A</option></select><input value="1"></div>
      <div id="seq-transport"><button class="seq-play playing">Play</button></div>
      <dialog open><p>Text</p><menu><button>OK</button></menu>
        <fieldset><legend>Group</legend>Content</fieldset>
        <fieldset class="sig-measure-box"><legend>Measure</legend>Content</fieldset>
      </dialog>
      <div class="ctx-menu"><button class="ctx-item">Item</button></div>
      <div class="module" style="--mod-color: #ff0000"></div>`)}`);
        const results = await win.webContents.executeJavaScript(`(async () => {
      const dialogs = [];
      const module = document.querySelector('.module');
      const name = document.createElement('span');
      name.className = 'module-name custom';
      module.append(name);
      name.textContent = 'Short';
      const shortWidth = module.getBoundingClientRect().width;
      name.textContent = 'A very long module name that must be completely visible '.repeat(20);
      const moduleStyle = getComputedStyle(name);
      const moduleSizing = {
        shortWidth, width: module.getBoundingClientRect().width, viewport: innerWidth,
        labelWidth: name.clientWidth, textWidth: name.scrollWidth,
        overflow: moduleStyle.overflow, maxWidth: moduleStyle.maxWidth,
      };
      for (const modal of [false, true]) {
        const dialog = document.createElement('dialog');
        document.body.append(dialog);
        modal ? dialog.showModal() : dialog.show();
        const style = getComputedStyle(dialog);
        const backdrop = getComputedStyle(dialog, '::backdrop');
        dialogs.push({ modal, animation: style.animationName, transition: style.transitionDuration,
          opacity: style.opacity, transform: style.transform, backdropAnimation: backdrop.animationName,
          backdropBackground: backdrop.backgroundColor, backdropFilter: backdrop.backdropFilter });
        dialog.close();
        dialog.remove();
      }
      const surfaces = ['body', '.splitter', '.splitter.horizontal', '#seq-bar select',
        '#seq-bar input', 'dialog', 'dialog menu button', '.ctx-menu'].map(selector => {
        const style = getComputedStyle(document.querySelector(selector));
        return { selector, background: style.backgroundColor, image: style.backgroundImage, filter: style.filter };
      });
      const textures = [];
      for (const axis of ['h', 'v']) {
        const url = getComputedStyle(document.documentElement).getPropertyValue('--wood-' + axis).trim();
        const image = new Image();
        image.src = url.slice(5, -2);
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let min = 255, max = 0, tint = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          min = Math.min(min, pixels[i]);
          max = Math.max(max, pixels[i]);
          tint = Math.max(tint, Math.abs(pixels[i] - pixels[i + 1]), Math.abs(pixels[i] - pixels[i + 2]));
        }
        textures.push({ axis, min, max, tint });
      }
      return { surfaces, textures, dialogs, moduleSizing,
        ink: getComputedStyle(document.querySelector('dialog p')).color,
        playing: {
          background: getComputedStyle(document.querySelector('.playing')).backgroundColor,
          border: getComputedStyle(document.querySelector('.playing')).borderTopColor,
          icon: getComputedStyle(document.querySelector('.playing')).color,
        },
        moduleColor: getComputedStyle(document.querySelector('.module')).getPropertyValue('--mod-color').trim() };
    })()`);
        const groupboxStyles = await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('fieldset'), el => {
      const style = getComputedStyle(el);
      return { border: style.borderTopWidth, top: style.borderTopColor, bottom: style.borderBottomColor,
        shadow: style.boxShadow, radius: style.borderRadius, legend: getComputedStyle(el.querySelector('legend')).textShadow };
    })`);
        assert.deepEqual(groupboxStyles[0], groupboxStyles[1], 'plain and time-signature groupboxes share the raised-wood style');
        assert.equal(groupboxStyles[0].border, '2px');
        assert.notEqual(groupboxStyles[0].top, groupboxStyles[0].bottom, 'bevel has distinct highlight and shade');
        assert.ok(groupboxStyles[0].shadow.includes('inset'), 'raised border has inner relief');
        assert.notEqual(groupboxStyles[0].legend, 'none', 'legend has matching engraved shading');
        assert.ok(results.moduleSizing.width > results.moduleSizing.viewport, 'long module names can grow beyond the viewport');
        assert.ok(results.moduleSizing.width > results.moduleSizing.shortWidth, 'module width follows its name');
        assert.equal(results.moduleSizing.labelWidth, results.moduleSizing.textWidth, 'full module name fits without clipping');
        assert.equal(results.moduleSizing.maxWidth, 'none', 'custom names have no width cap');
        for (const dialog of results.dialogs) {
            assert.equal(dialog.animation, 'none', 'dialogs open without animation');
            assert.equal(dialog.transition, '0s', 'dialogs open without transition');
            assert.equal(dialog.opacity, '1', 'dialogs are immediately fully visible');
            assert.equal(dialog.transform, 'none', 'dialogs open without movement or scaling');
            assert.equal(dialog.backdropAnimation, 'none', 'modal backdrops do not animate');
            assert.equal(dialog.backdropBackground, 'rgba(0, 0, 0, 0)', 'dialogs do not darken the background');
            assert.equal(dialog.backdropFilter, 'none', 'dialogs do not blur the background');
        }
        for (const { selector, image, filter } of results.surfaces) {
            assert.ok(image.includes('data:image/svg+xml'), selector + ' retains wood texture');
            assert.equal(filter, 'none', selector + ' does not desaturate its children');
        }
        for (const { axis, min, max, tint } of results.textures) {
            assert.equal(tint, 0, axis + ' grain is grayscale');
            assert.ok(max - min > 20, axis + ' grain retains visible tonal variation');
            assert.ok(max < 128, axis + ' grain stays dark');
        }
        assert.equal(results.ink, 'rgb(229, 229, 229)');
        assert.deepEqual(results.playing, {
            background: 'rgb(48, 71, 59)', border: 'rgb(96, 124, 105)', icon: 'rgb(215, 227, 218)',
        }, 'playback indicator uses muted green with a legible light icon');
        assert.equal(results.moduleColor, '#ff0000', 'module color is unchanged');
        const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
            .replace('<script type="module" src="src/main.js"></script>', `<script type="module">
        import { initWoodTheme } from '/src/woodtheme.js';
        import { createPreferencesManager } from '/src/preferences.js';
        import { createPreferencesDialog } from '/src/preferencesdialog.js';
        import { registerInterfacePreferences } from '/src/interfacepreferences.js';
        import { registerAudioPreferences } from '/src/audiopreferences.js';
        import { registerTimelinePreferences } from '/src/timelinepreferences.js';
        import { registerPianorollPreferences } from '/src/pianorollpreferences.js';
        import { registerPatcherPreferences } from '/src/patcherpreferences.js';
        import { registerMidiPreferences } from '/src/midipreferences.js';
        import { sigDialog } from '/src/dialogs.js';
        import { showMenu, closeMenu } from '/src/seq/menu.js';
        window.openTestMenu = () => showMenu({ x: 620, y: 300, items: [
          { label: 'Export…', children: Array.from({ length: 60 }, (_, i) => ({
            label: i === 0 ? 'Export Audio…' : 'Export destination ' + i,
            shortcut: i === 0 ? 'Ctrl+E' : '',
            action: () => { window.menuChoice = i; },
          })) },
          { label: 'Exit', action() {} },
        ] });
        window.closeTestMenu = closeMenu;
        window.openSig = (options) => { window.sigResult = undefined; sigDialog(options).then(result => { window.sigResult = result; }); };
        window.themeErrors = [];
        window.preferencesManager = createPreferencesManager();
        initWoodTheme(window.preferencesManager);
        registerInterfacePreferences(window.preferencesManager);
        window.preferencesManager.register({ id: 'test.enabled', category: 'Testing', label: 'Enabled', type: 'boolean', defaultValue: true });
        window.preferencesManager.register({ id: 'test.level', category: 'Testing', label: 'Level', type: 'number', min: 0, max: 1, defaultValue: 0.5 });
        window.preferencesManager.register({ id: 'test.mode', category: 'Testing', label: 'Mode', type: 'select', defaultValue: 'auto', options: [{ value: 'auto', label: 'Automatic' }, { value: 'manual', label: 'Manual' }] });
        window.timelineDisplay = registerTimelinePreferences(window.preferencesManager);
        window.pianorollSettings = registerPianorollPreferences(window.preferencesManager);
        window.patcherSettings = registerPatcherPreferences(window.preferencesManager);
        window.midiSelection = 'auto';
        window.midiDevices = [{ name: 'Keyboard' }];
        registerMidiPreferences(window.preferencesManager, () => ({
          selected: () => window.midiSelection,
          select: value => { window.midiSelection = value; },
          inputs: () => window.midiDevices,
          enable: async () => { window.midiDevices = [{ name: 'Keyboard' }, { name: 'New Controller' }]; return true; },
        }));
        registerAudioPreferences(window.preferencesManager);
        await window.preferencesManager.load();
        window.savedPreferences = [];
        window.openPreferences = createPreferencesDialog(window.preferencesManager, {
          onSaved: previous => window.savedPreferences.push([previous['audio.latency'], window.preferencesManager.get('audio.latency')]),
        });
      </script>`);
        const routes = new Map([
            ['/', ['text/html', html]],
            ['/style.css', ['text/css', css]],
            ['/src/dsp/analysis.js', ['text/javascript', readFileSync(new URL('../src/dsp/analysis.js', import.meta.url), 'utf8')]],
            ['/src/audioeditor/id.js', ['text/javascript', readFileSync(new URL('../src/audioeditor/id.js', import.meta.url), 'utf8')]],
            ['/src/seq/menu.js', ['text/javascript', readFileSync(new URL('../src/seq/menu.js', import.meta.url), 'utf8')]],
            ...['woodtheme', 'modcolor', 'preferences', 'preferencesdialog', 'interfacepreferences', 'audiopreferences', 'timelinepreferences', 'pianorollpreferences', 'patcherpreferences', 'midipreferences', 'font', 'midi', 'modmidi', 'dialogs', 'song', 'curve', 'fileformat', 'shortcuts'].map(name => [`/src/${name}.js`, ['text/javascript',
                readFileSync(new URL('../src/' + name + '.js', import.meta.url), 'utf8')]]),
        ]);
        server = http.createServer((req, res) => {
            const route = routes.get(req.url);
            res.writeHead(route ? 200 : 404, { 'Content-Type': route?.[0] ?? 'text/plain' });
            res.end(route?.[1] ?? 'Not found');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const url = `http://127.0.0.1:${server.address().port}/`;
        await win.loadURL(url);
        const run = code => win.webContents.executeJavaScript(code);
        const tint = () => run("getComputedStyle(document.documentElement).getPropertyValue('--wood-tint').trim()");
        const change = rgb => run(`(() => {
      ['r', 'g', 'b'].forEach((c, i) => { document.getElementById('pref-interface-woodTint-' + c).value = ${JSON.stringify(rgb)}[i]; });
      document.getElementById('pref-interface-woodTint-r').dispatchEvent(new Event('input'));
    })()`);
        const submit = value => run(`document.querySelector('#preferences-dialog form').requestSubmit(document.querySelector('#preferences-dialog button[value="${value}"]'))`);
        const open = () => run('window.openPreferences()');
        const flushClose = () => run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        await run(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const check = () => {
        if (typeof window.openPreferences === 'function') resolve();
        else if (Date.now() >= deadline) reject(new Error('Preferences UI did not initialize'));
        else setTimeout(check, 10);
      };
      check();
    })`);
        const initialSize = win.getSize();
        for (const width of [1200, 360]) {
            win.setSize(width, 700);
            const positions = await run(`(() => {
        const clock = document.getElementById('clock');
        const time = document.getElementById('seq-time');
        clock.textContent = '23:59:59';
        time.textContent = '100:00';
        const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
        return { clockParent: clock.parentElement.id, timeParent: time.parentElement.id,
          cursors: ['#panel-split', '#seq-split', '#seq-hsplit', '.seq-grab', '#seq-play'].map(selector => getComputedStyle(document.querySelector(selector)).cursor),
          areas: ['seq', 'seq-split', 'patcher', 'seq-hsplit', 'arranger'].map(id => ({ id, ...rect(document.getElementById(id)) })),
          upper: Array.from(document.getElementById('seq-split').children, el => el.id),
          lower: Array.from(document.getElementById('seq-hsplit').children, el => el.id),
          clock: rect(clock), toolbar: rect(document.getElementById('seq-bar')),
          time: rect(time), transport: rect(document.getElementById('seq-transport')), width: innerWidth };
      })()`);
            assert.equal(positions.clockParent, 'seq-hsplit', 'wall clock is on the lower divider');
            assert.equal(positions.timeParent, 'seq-split', 'playhead time is on the upper divider');
            assert.deepEqual(positions.cursors, ['move', 'move', 'move', 'move', 'default'], 'divider cursors indicate both axes without overriding toolbar buttons');
            assert.deepEqual(positions.upper, ['crumbs', 'seq-transport', 'seq-time'], 'upper divider holds the patch path and transport');
            assert.deepEqual(positions.lower, ['brand', 'seq-bar', 'clock'], 'lower divider holds the menu and clip controls');
            assert.deepEqual(await run("Array.from(document.getElementById('workspace').children, el => el.id)"),
                ['seq', 'seq-split', 'patcher', 'seq-hsplit', 'arranger'], 'DOM and keyboard order follow the visible editor-first layout');
            assert.equal(await run("document.getElementById('seq-hsplit').getAttribute('aria-controls')"), 'patcher arranger');
            for (let i = 1; i < positions.areas.length; i++) {
                assert.ok(Math.abs(positions.areas[i - 1].bottom - positions.areas[i].top) < 1, `${width}: ${positions.areas[i].id} follows the preceding area`);
            }
            assert.ok(positions.toolbar.right <= positions.clock.left, `${width}: clock clears the toolbar`);
            assert.ok(positions.transport.right <= positions.time.left && positions.time.right <= positions.width, `${width}: playhead time fits beside transport`);
            if (width === 1200) {
                const labelEdges = await run(`(() => {
          const edges = [];
          for (const field of document.querySelectorAll('#seq-bar .seq-field:has(> .seq-grab)')) {
            const label = field.querySelector('.seq-grab').getBoundingClientRect();
            const bounds = field.getBoundingClientRect();
            if (!bounds.width) continue;
            for (const [x, y] of [[label.left + label.width / 2, bounds.top + 1],
              [label.left + label.width / 2, bounds.bottom - 1], [label.right + 2, label.top + label.height / 2]]) {
              const hit = document.elementFromPoint(x, y);
              edges.push({ field: field.textContent.trim(), cursor: getComputedStyle(hit).cursor,
                control: !!hit.closest('button, input, select, .spinbox') });
            }
          }
          return edges;
        })()`);
                assert.ok(labelEdges.length >= 9, 'checks top, bottom and inter-control gaps of the visible labels');
                assert.ok(labelEdges.every(edge => edge.cursor === 'move' && !edge.control),
                    `label edges retain the divider cursor and hit area: ${JSON.stringify(labelEdges)}`);
            }
        }
        win.setSize(...initialSize);
        if (process.argv.includes('--layout-only')) {
            console.log('Workspace layout UI tests passed');
            app.exit(0);
            return;
        }
        assert.equal(await tint(), defaultTint, 'existing default tint is preserved');
        await open();
        assert.equal(await run("document.activeElement.id"), 'preferences-categories', 'category list receives focus');
        assert.deepEqual(await run("Array.from(document.getElementById('preferences-categories').options, o => o.text)"), ['Interface', 'Testing', 'Timeline', 'Pianoroll', 'Spectrum Analyser', 'MIDI', 'Audio']);
        const groups = await run(`Array.from(document.querySelectorAll('#preferences-content fieldset'), group => ({
      label: group.querySelector('legend')?.textContent,
      border: getComputedStyle(group).borderTopWidth,
      padding: getComputedStyle(group).paddingTop
    }))`);
        assert.deepEqual(groups.map(g => g.label), ['App Texture', 'UI Tint', 'Launch in full screen', 'Global Font Scaling']);
        assert.ok(groups.every(g => g.border === '2px' && g.padding === '16px'), 'each setting has a raised padded groupbox');
        const texture = () => run("document.documentElement.dataset.appTexture");
        const changeTexture = value => run(`(() => {
      const input = document.getElementById('pref-interface-appTexture');
      input.value = '${value}'; input.dispatchEvent(new Event('change'));
    })()`);
        const surfaceImages = () => run(`['body', '#panel-split', '#seq-split', '#preferences-dialog', '.ctx-menu']
      .map(selector => { const el = document.querySelector(selector); return el ? getComputedStyle(el).backgroundImage : null; })`);
        assert.equal(await texture(), 'wood', 'wood is the default material');
        assert.deepEqual(await run("Array.from(document.getElementById('pref-interface-appTexture').options, o => o.value)"),
            ['wood', 'flat']);
        const woodImages = await surfaceImages();
        await changeTexture('flat');
        assert.equal(await texture(), 'flat', 'flat previews immediately');
        const images = await surfaceImages();
        for (const index of [0, 1, 2, 3]) {
            assert.notEqual(images[index], woodImages[index], `flat changes surface ${index}`);
        }
        assert.ok(images[0].includes('linear-gradient'), 'flat frame has a shaded edge');
        for (const index of [1, 2]) {
            assert.ok(images[index].includes('12%') && images[index].includes('88%'), 'flat dividers have narrow shaded edges');
            assert.ok(!images[index].includes('url('), 'flat dividers have no grain');
        }
        assert.equal(images[3], 'none', 'flat dialog is solid');
        const rulerImage = await run(`(() => {
      const ruler = document.createElement('div');
      ruler.className = 'splitter roll-wood';
      document.getElementById('roll').append(ruler);
      const image = getComputedStyle(ruler).backgroundImage;
      ruler.remove();
      return image;
    })()`);
        assert.equal(rulerImage, images[1], 'velocity ruler uses the vertical flat bevel');
        for (const material of ['wood', 'flat']) {
            await changeTexture(material);
            await change([192, 64, 32]);
            const red = await run(`(() => {
          const root = getComputedStyle(document.documentElement);
          return [root.getPropertyValue('--material-h'), getComputedStyle(document.querySelector('#preferences-dialog')).backgroundColor];
        })()`);
            await change([32, 64, 192]);
            const blue = await run(`(() => {
          const root = getComputedStyle(document.documentElement);
          return [root.getPropertyValue('--material-h'), getComputedStyle(document.querySelector('#preferences-dialog')).backgroundColor];
        })()`);
            assert.notEqual(red[0], blue[0], `${material} texture follows UI Tint`);
            assert.notEqual(red[1], blue[1], `${material} dialog color follows UI Tint`);
        }
        await submit('cancel'); await flushClose();
        assert.equal(await texture(), 'wood', 'Cancel restores the saved material');
        await open(); await changeTexture('flat'); await submit('ok'); await flushClose();
        await win.loadURL(url);
        assert.equal(await texture(), 'flat', 'saved material survives reload');
        await open();
        await run("document.querySelector('[aria-label=\"Reset App Texture to default\"]').click()");
        assert.equal(await texture(), 'wood', 'Reset previews the default material');
        await submit('cancel'); await flushClose();
        assert.equal(await texture(), 'flat', 'Cancel discards material reset');
        await open(); await changeTexture('wood'); await submit('ok'); await flushClose();
        for (const removed of ['metal', 'stone']) {
            await run(`localStorage.setItem('philsynth:preferences', JSON.stringify({
        format: 'philsynth-preferences', version: 1,
        values: { 'interface.appTexture': '${removed}', 'interface.woodTint': '#804020', 'audio.latency': '5' }
      }))`);
            await win.loadURL(url);
            assert.equal(await texture(), 'flat', `${removed} migrates to flat`);
            assert.equal(await tint(), '#804020', 'migration preserves the saved tint');
            assert.equal(await run("window.preferencesManager.get('audio.latency')"), '5', 'migration preserves other preferences');
            await run("window.preferencesManager.save({ 'audio.latency': '10' })");
            assert.equal(await run("JSON.parse(localStorage.getItem('philsynth:preferences')).values['interface.appTexture']"), 'flat',
                'the migrated texture is saved with the next preference change');
        }
        assert.match(await run(`(async () => {
      const { createPreferencesManager } = await import('/src/preferences.js');
      const manager = createPreferencesManager({ storage: { load: async () => JSON.stringify({
        format: 'philsynth-preferences', version: 1, values: { 'interface.appTexture': 'invalid' }
      }) } });
      manager.register(window.preferencesManager.entries().find(item => item.id === 'interface.appTexture'));
      try { await manager.load(); return 'accepted'; } catch (error) { return error.message; }
    })()`), /Invalid value for App Texture/, 'unrecognized textures remain invalid');
        await run("localStorage.removeItem('philsynth:preferences')");
        await win.loadURL(url); await open();
        const borderBeforeTint = await run("getComputedStyle(document.querySelector('.preference')).borderTopColor");
        await change([64, 128, 192]);
        assert.notEqual(await run("getComputedStyle(document.querySelector('.preference')).borderTopColor"), borderBeforeTint,
            'groupbox bevel follows the wood tint preview');
        assert.equal(await tint(), '#4080c0', 'RGB input previews immediately');
        assert.equal(await run("localStorage.getItem('philsynth:preferences')"), null, 'preview does not save');
        const tintedGrain = await run(`(async () => {
      const image = new Image();
      const url = getComputedStyle(document.documentElement).getPropertyValue('--wood-h').trim();
      image.src = url.slice(5, -2);
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let min = 255, max = 0, blue = true;
      for (let i = 0; i < data.length; i += 4) {
        min = Math.min(min, data[i + 2]); max = Math.max(max, data[i + 2]);
        blue &&= data[i + 2] > data[i + 1] && data[i + 1] > data[i];
      }
      return { min, max, blue };
    })()`);
        assert.equal(tintedGrain.blue, true, 'tint colors the rendered grain');
        assert.ok(tintedGrain.max - tintedGrain.min > 20, 'tinted grain keeps tonal detail');
        await submit('cancel');
        await flushClose();
        assert.equal(await tint(), defaultTint, 'Cancel restores the previous tint');
        const audioCategory = () => run(`(() => {
      const list = document.getElementById('preferences-categories');
      list.value = 'Audio'; list.dispatchEvent(new Event('change'));
    })()`);
        const audioChange = value => run(`(() => {
      const input = document.getElementById('pref-audio-latency');
      input.value = '${value}'; input.dispatchEvent(new Event('change'));
    })()`);
        await run('window.savedPreferences = []');
        await open();
        await audioCategory();
        assert.equal(await run("document.querySelector('#preferences-content legend').textContent"), 'Audio Latency');
        assert.equal(await run("document.getElementById('pref-audio-latency').value"), 'interactive');
        assert.deepEqual(await run("Array.from(document.getElementById('pref-audio-latency').options, option => option.value)"), ['interactive', '5', '10', '20', '40', '80', '160']);
        await audioChange('80');
        await submit('cancel'); await flushClose();
        assert.equal(await run("window.preferencesManager.get('audio.latency')"), 'interactive', 'Cancel does not save audio latency');
        assert.deepEqual(await run('window.savedPreferences'), [], 'Cancel does not notify about a saved change');
        await open(); await audioCategory();
        await audioChange('5');
        await submit('ok'); await flushClose();
        assert.deepEqual(await run('window.savedPreferences'), [['interactive', '5']], 'successful save reports the old and new latency');
        await win.loadURL(url);
        await open(); await audioCategory();
        assert.equal(await run("document.getElementById('pref-audio-latency').value"), '5', 'audio latency survives reload');
        await run("document.querySelector('#preferences-content .preference-reset').click()");
        assert.equal(await run("document.getElementById('pref-audio-latency').value"), 'interactive', 'Reset selects the interactive default');
        await submit('cancel'); await flushClose();
        assert.equal(await run("window.preferencesManager.get('audio.latency')"), '5', 'Cancel discards an audio latency reset');
        await win.loadURL(url);
        await open();
        await change([64, 128, 192]);
        await submit('ok');
        await flushClose();
        await win.loadURL(url);
        assert.equal(await tint(), '#4080c0', 'saved tint survives reload');
        await open();
        await run("document.querySelector('[aria-label=\"Reset UI Tint to default\"]').click()");
        assert.equal(await tint(), defaultTint, 'Reset previews the existing default');
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await flushClose();
        assert.equal(await run("document.getElementById('preferences-dialog').open"), false, 'Escape closes the dialog');
        assert.equal(await tint(), '#4080c0', 'Escape restores saved tint');
        await open();
        await change([0, 0, 0]);
        assert.equal(await tint(), '#181818', 'black preserves a grain floor');
        await change([255, 255, 255]);
        assert.equal(await tint(), '#d8d8d8', 'white preserves shading headroom');
        await run("Storage.prototype.setItem = () => { throw new Error('Storage blocked'); }; void 0");
        await submit('ok');
        assert.equal(await run("document.getElementById('preferences-dialog').open"), true, 'save failures keep the dialog open');
        assert.match(await run("document.getElementById('preferences-error').textContent"), /Could not save.*Storage blocked/);
        await submit('cancel');
        await flushClose();
        assert.equal(await tint(), '#4080c0');
        await win.loadURL(url);
        await open();
        await change([128, 64, 32]);
        await run("document.getElementById('preferences-categories').focus()");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
        await flushClose();
        assert.equal(await run("document.getElementById('preferences-categories').value"), 'Testing', 'keyboard selects categories');
        await run(`(() => {
      const input = document.getElementById('pref-test-enabled');
      input.checked = false; input.dispatchEvent(new Event('change'));
      const mode = document.getElementById('pref-test-mode');
      mode.value = 'manual'; mode.dispatchEvent(new Event('change'));
      const level = document.getElementById('pref-test-level');
      level.value = 0.75; level.dispatchEvent(new Event('change'));
    })()`);
        await run(`(() => {
      const list = document.getElementById('preferences-categories');
      list.value = 'Interface'; list.dispatchEvent(new Event('change'));
    })()`);
        assert.equal(await run("document.getElementById('pref-interface-woodTint-r').value"), '128', 'drafts survive category switches');
        await submit('ok');
        await flushClose();
        assert.equal(await run("window.preferencesManager.get('test.enabled')"), false);
        assert.equal(await run("window.preferencesManager.get('test.mode')"), 'manual');
        assert.equal(await run("window.preferencesManager.get('test.level')"), 0.75);
        assert.equal(await tint(), '#804020');
        await win.loadURL(url);
        assert.equal(await tint(), '#804020', 'multiple categories save together');
        const dividerSizes = () => run(`(() => {
      const panel = document.getElementById('panel-split');
      const grip = getComputedStyle(panel, '::after');
      return {
        panel: panel.getBoundingClientRect().width,
        upper: document.getElementById('seq-split').getBoundingClientRect().height,
        lower: document.getElementById('seq-hsplit').getBoundingClientRect().height,
        grip: parseFloat(grip.width) + 4
      };
    })()`);
        await open();
        const before = await dividerSizes();
        assert.equal(before.panel * 2, before.upper, 'vertical divider is half the horizontal thickness');
        assert.equal(before.panel * 2, before.lower);
        assert.ok(before.panel >= before.grip + 4, 'grip fits with padding');
        await run("document.documentElement.style.setProperty('--seq-divider', '63px')");
        const resized = await dividerSizes();
        assert.equal(resized.panel, 31.5, 'vertical thickness follows half the shared horizontal size');
        assert.equal(resized.upper, 63);
        assert.equal(resized.lower, 63);
        await run("document.documentElement.style.removeProperty('--seq-divider')");
        assert.equal(await run("document.getElementById('pref-interface-controllerPanelDividerWidth')"), null, 'divider width preference is removed');
        assert.equal(await run("document.getElementById('pref-interface-launchFullscreen').checked"), true, 'fullscreen checkbox defaults on');
        await run(`(() => {
      const input = document.getElementById('pref-interface-launchFullscreen');
      input.checked = false; input.dispatchEvent(new Event('change'));
    })()`);
        await submit('cancel'); await flushClose();
        assert.equal((await dividerSizes()).panel, before.panel, 'Cancel leaves the fixed divider width unchanged');
        assert.equal(await run("window.preferencesManager.get('interface.launchFullscreen')"), true, 'Cancel keeps the saved launch mode');
        await open();
        await run(`(() => {
      const fullscreen = document.getElementById('pref-interface-launchFullscreen');
      fullscreen.checked = false; fullscreen.dispatchEvent(new Event('change'));
    })()`);
        await submit('ok'); await flushClose();
        await win.loadURL(url);
        assert.equal((await dividerSizes()).panel, before.panel, 'divider thickness stays fixed after reload');
        assert.equal(await run("window.preferencesManager.get('interface.launchFullscreen')"), false, 'launch mode survives reload');
        assert.equal(win.isFullScreen(), false, 'saving launch preference does not change the current window');
        win.webContents.setZoomFactor(1.5);
        const scaled = await dividerSizes();
        assert.equal(scaled.panel * 2, scaled.upper, 'divider thickness ratio is preserved under app scaling');
        assert.equal(win.webContents.getZoomFactor(), 1.5, 'app scaling remains active');
        assert.equal(scaled.upper, before.upper);
        assert.equal(scaled.lower, before.lower);
        win.webContents.setZoomFactor(1);
        await open();
        const timelineCategory = () => run(`(() => {
      const list = document.getElementById('preferences-categories');
      list.value = 'Timeline'; list.dispatchEvent(new Event('change'));
    })()`);
        await timelineCategory();
        assert.deepEqual(await run("Array.from(document.querySelectorAll('#preferences-content legend'), el => el.textContent)"), ['Show Input Grid', 'Show Vertical Barlines']);
        assert.deepEqual(await run("Array.from(document.querySelectorAll('#preferences-content input'), el => el.checked)"), [true, true]);
        const hideTimeline = () => run(`document.querySelectorAll('#preferences-content input').forEach(input => {
      input.checked = false; input.dispatchEvent(new Event('change'));
    })`);
        await hideTimeline();
        assert.deepEqual(await run('window.timelineDisplay'), { showInputGrid: false, showVerticalBarlines: false });
        await submit('cancel'); await flushClose();
        assert.deepEqual(await run('window.timelineDisplay'), { showInputGrid: true, showVerticalBarlines: true });
        await open(); await timelineCategory(); await hideTimeline();
        await submit('ok'); await flushClose();
        await win.loadURL(url);
        assert.deepEqual(await run('window.timelineDisplay'), { showInputGrid: false, showVerticalBarlines: false }, 'timeline display preferences survive reload');
        const pianorollCategory = () => run(`(() => {
      const list = document.getElementById('preferences-categories');
      list.value = 'Pianoroll'; list.dispatchEvent(new Event('change'));
    })()`);
        const unsnapVelocity = () => run(`(() => {
      const input = document.getElementById('pref-pianoroll-snapVelocity');
      input.checked = false; input.dispatchEvent(new Event('change'));
    })()`);
        await open(); await pianorollCategory();
        assert.deepEqual(await run("Array.from(document.querySelectorAll('#preferences-content legend'), el => el.textContent)"), ['Snap velocity values to 16 step grid.', 'Show Noteheads']);
        assert.equal(await run("document.getElementById('pref-pianoroll-snapVelocity').type"), 'checkbox');
        await unsnapVelocity();
        assert.equal(await run('window.pianorollSettings.snapVelocity'), false);
        await submit('cancel'); await flushClose();
        assert.equal(await run('window.pianorollSettings.snapVelocity'), true);
        await open(); await pianorollCategory(); await unsnapVelocity();
        await submit('ok'); await flushClose();
        await win.loadURL(url);
        assert.equal(await run('window.pianorollSettings.snapVelocity'), false, 'piano-roll preferences survive reload');
        const patcherCategory = () => run(`(() => {
      const list = document.getElementById('preferences-categories');
      list.value = 'Spectrum Analyser'; list.dispatchEvent(new Event('change'));
    })()`);
        const upward = () => run(`(() => {
      const input = document.getElementById('pref-patcher-spectrumFlowDirection');
      input.value = 'up'; input.dispatchEvent(new Event('change'));
    })()`);
        await open(); await patcherCategory();
        assert.deepEqual(await run("Array.from(document.querySelectorAll('#preferences-content legend'), el => el.textContent)"), ['Spectrum Analyser flow direction', 'Spectrum Analyser FFT size', 'Spectrum Analyser speed']);
        await run(`(() => {
      const input = document.getElementById('pref-patcher-spectrumSize');
      input.value = '8192'; input.dispatchEvent(new Event('change'));
    })()`);
        assert.equal(await run('window.patcherSettings.spectrumSize'), 8192);
        await upward();
        assert.equal(await run('window.patcherSettings.spectrumFlowDirection'), 'up');
        await submit('cancel'); await flushClose();
        assert.equal(await run('window.patcherSettings.spectrumFlowDirection'), 'down');
        assert.equal(await run('window.patcherSettings.spectrumSize'), 4096, 'Cancel restores the FFT size');
        await open(); await patcherCategory(); await upward();
        await run(`(() => {
      const input = document.getElementById('pref-patcher-spectrumSize');
      input.value = '8192'; input.dispatchEvent(new Event('change'));
    })()`);
        await submit('ok'); await flushClose();
        await win.loadURL(url);
        assert.equal(await run('window.patcherSettings.spectrumFlowDirection'), 'up', 'patcher preferences survive reload');
        assert.equal(await run('window.patcherSettings.spectrumSize'), 8192, 'FFT size survives reload');
        assert.deepEqual(await run('window.themeErrors'), []);
        await open();
        const midiCategory = () => run(`(() => {
      const list = document.getElementById('preferences-categories');
      list.value = 'MIDI'; list.dispatchEvent(new Event('change'));
    })()`);
        await midiCategory();
        assert.deepEqual(await run("Array.from(document.querySelector('#pref-midi-input').options, o => o.value)"), ['auto', 'Keyboard']);
        await run("document.querySelector('#pref-midi-input').value = 'Keyboard'; document.querySelector('#pref-midi-input').dispatchEvent(new Event('change'))");
        assert.equal(await run('window.midiSelection'), 'Keyboard');
        await run("document.querySelector('.preference-refresh').click()");
        await flushClose();
        assert.deepEqual(await run("Array.from(document.querySelector('#pref-midi-input').options, o => o.value)"), ['auto', 'Keyboard', 'New Controller']);
        assert.equal(await run("document.querySelector('#pref-midi-input').value"), 'Keyboard', 're-scan preserves the draft');
        await submit('cancel'); await flushClose();
        assert.equal(await run('window.midiSelection'), 'auto', 'Cancel restores MIDI input');
        await open(); await midiCategory();
        await run("document.querySelector('#pref-midi-input').value = 'New Controller'; document.querySelector('#pref-midi-input').dispatchEvent(new Event('change'))");
        await submit('ok'); await flushClose();
        await win.loadURL(url);
        assert.equal(await run('window.midiSelection'), 'New Controller', 'input selection persists through reload');
        await open(); await midiCategory();
        assert.equal(await run("document.querySelector('#pref-midi-input option:checked').textContent"), 'New Controller (not connected)');
        await run("document.querySelector('.preference-reset').click()");
        assert.equal(await run('window.midiSelection'), 'auto');
        await submit('cancel'); await flushClose();
        assert.equal(await run('window.midiSelection'), 'New Controller');
        await run("window.openSig({ num: 7, den: 8 })");
        assert.equal(await run("document.querySelectorAll('#sig-measure .sig-beat').length"), 7);
        assert.equal(await run("document.querySelectorAll('#sig-measure .sig-stave-line').length"), 10, 'two octaves have ten black-key stave lines, not key rectangles');
        assert.equal(await run("document.querySelectorAll('#sig-measure .sig-stave-line.three').length"), 6, 'three-line groups are thicker');
        assert.equal(await run("document.querySelectorAll('#sig-measure .sig-stave-line.central').length"), 2, 'central C#4 and D#4 lines are dashed');
        const measureSize = () => run(`(() => {
      const dialog = document.getElementById('sig-dialog').getBoundingClientRect();
      const preview = document.getElementById('sig-measure');
      const rows = Array.from(preview.querySelectorAll('button'), row => row.getBoundingClientRect());
      return { height: preview.clientHeight, dialogHeight: dialog.height, fits: preview.scrollHeight === preview.clientHeight,
        rowsFit: rows.every(row => row.height > 0) && Math.abs(rows.at(-1).bottom - preview.getBoundingClientRect().bottom) < 1 };
    })()`);
        const initialMeasureSize = await measureSize();
        assert.ok(initialMeasureSize.height > 200, 'editor uses the available window height');
        assert.ok(initialMeasureSize.fits && initialMeasureSize.rowsFit);
        win.webContents.debugger.attach('1.3');
        await win.webContents.debugger.sendCommand('DOM.enable');
        await win.webContents.debugger.sendCommand('CSS.enable');
        const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument');
        for (const index of [0, 1]) {
            await run(`document.querySelectorAll('#sig-measure button')[${index}].style.transition = 'none'`);
            const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', {
                nodeId: root.nodeId, selector: `#sig-measure button:nth-of-type(${index + 1})`,
            });
            await win.webContents.debugger.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
            assert.equal(await run(`getComputedStyle(document.querySelectorAll('#sig-measure button')[${index}]).backgroundColor`),
                'rgba(255, 255, 255, 0.14)', 'hover highlight is visible on both light and shaded beats');
            await win.webContents.debugger.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
        }
        win.webContents.debugger.detach();
        assert.equal(await run(`(() => {
      const thin = document.querySelector('.sig-stave-line').getBoundingClientRect().width;
      const thick = document.querySelector('.sig-stave-line.three').getBoundingClientRect().width;
      return Math.abs(thick / thin - 2) < 0.02;
    })()`), true, 'stave thickness matches the piano-roll two/three grouping');
        await run("document.querySelectorAll('#sig-measure button')[0].click(); document.querySelectorAll('#sig-measure button')[2].click()");
        assert.deepEqual(await run("Array.from(document.querySelectorAll('#sig-measure button'), row => row.getAttribute('aria-pressed'))"), ['false', 'true', 'false', 'true', 'true', 'true', 'true']);
        await run("document.querySelector('#sig-dialog form').requestSubmit(document.querySelector('#sig-dialog button[value=\"ok\"]'))");
        await flushClose();
        assert.deepEqual(await run('window.sigResult'), { num: 7, den: 8, gridBeats: [1, 3, 4, 5, 6] });
        await run("window.openSig({ num: 7, den: 8, gridBeats: [0, 2, 6] })");
        await run("document.getElementById('sig-num').value = 3; document.getElementById('sig-num').dispatchEvent(new Event('input'))");
        assert.equal(await run("document.querySelectorAll('#sig-measure button').length"), 3);
        assert.equal(await run("Array.from(document.querySelectorAll('#sig-measure button')).every(row => row.getAttribute('aria-pressed') === 'true')"), true, 'numerator edits reset every beat to enabled');
        assert.deepEqual(await measureSize(), initialMeasureSize, 'changing numerator keeps dialog and measure height fixed');
        await run("document.getElementById('sig-num').value = 32; document.getElementById('sig-num').dispatchEvent(new Event('input'))");
        assert.deepEqual(await measureSize(), initialMeasureSize, 'even 32 beats fit the same editor area');
        await run("document.getElementById('sig-num').value = 5; document.getElementById('sig-num').dispatchEvent(new Event('input'))");
        await run("document.querySelector('#sig-dialog form').requestSubmit(document.querySelector('#sig-dialog button[value=\"ok\"]'))");
        await flushClose();
        assert.deepEqual(await run('window.sigResult'), { num: 5, den: 8, gridBeats: [0, 1, 2, 3, 4] }, 'numerator changes save all beats enabled');
        await run("window.openSig({ num: 7, den: 8, gridBeats: [0, 2, 6] })");
        assert.equal(await run("document.querySelectorAll('#sig-measure button[aria-pressed=\"true\"]').length"), 3, 'opening preserves saved beat selections');
        await run("document.getElementById('sig-den').value = 4; document.getElementById('sig-den').dispatchEvent(new Event('change'))");
        assert.equal(await run("document.querySelectorAll('#sig-measure button[aria-pressed=\"true\"]').length"), 7, 'denominator changes reset every beat to enabled');
        await run("document.querySelector('#sig-dialog form').requestSubmit(document.querySelector('#sig-dialog button[value=\"ok\"]'))");
        await flushClose();
        assert.deepEqual(await run('window.sigResult'), { num: 7, den: 4, gridBeats: [0, 1, 2, 3, 4, 5, 6] });
        await run("window.openSig({ num: 7, den: 8, gridBeats: [] })");
        await run("document.querySelector('#sig-measure button').click()");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await flushClose();
        assert.equal(await run('window.sigResult'), null, 'Escape discards measure edits');
        win.show();
        win.setContentSize(640, 360);
        await run("window.openSig({ num: 32, den: 8 })");
        assert.equal(await run("document.querySelectorAll('#sig-measure button').length"), 32);
        assert.equal(await run(`(() => {
      const dialog = document.getElementById('sig-dialog').getBoundingClientRect();
      const preview = document.getElementById('sig-measure');
      return dialog.top >= 0 && dialog.bottom <= innerHeight && preview.scrollHeight === preview.clientHeight;
    })()`), true, 'all 32 beats fit without measure scrolling in a short viewport');
        assert.ok((await measureSize()).rowsFit, 'entire measure scales to the editor height');
        const shortHeight = (await measureSize()).height;
        win.webContents.enableDeviceEmulation({
            screenPosition: 'desktop', screenSize: { width: 640, height: 720 },
            viewSize: { width: 640, height: 720 }, deviceScaleFactor: 1, scale: 1,
        });
        await run(`new Promise((resolve, reject) => {
      const deadline = performance.now() + 2000;
      function resized() {
        if (innerHeight > 660) return resolve();
        if (performance.now() > deadline) return reject(new Error('Window resize did not reach the renderer: ' + innerHeight));
        requestAnimationFrame(resized);
      }
      resized();
    })`);
        await flushClose();
        const tallHeight = (await measureSize()).height;
        assert.ok(tallHeight > shortHeight + 300, `editor grows with available window space: ${shortHeight} to ${tallHeight}`);
        await run("document.querySelector('#sig-dialog button[value=\"cancel\"]').click()");
        await flushClose();
        await run('window.openTestMenu(); true');
        const menuWidth = await run("document.querySelector('.ctx-menu').getBoundingClientRect().width");
        await run("document.querySelector('.ctx-menu > button').click()");
        assert.ok(await run("document.querySelector('.ctx-menu').getBoundingClientRect().width") >= menuWidth, 'inline expansion grows only when wider children need room');
        assert.equal(await run(`(() => {
      const label = document.querySelector('.ctx-group button > span');
      const range = document.createRange();
      range.selectNodeContents(label);
      return range.getClientRects().length === 1;
    })()`), true, 'expanded item labels fit on one row when the viewport has room');
        assert.equal(await run(`(() => {
      const menu = document.querySelector('.ctx-menu');
      const r = menu.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
        menu.scrollHeight > menu.clientHeight && getComputedStyle(menu).overflowY === 'auto';
    })()`), true, 'large folded menus fit the viewport and scroll vertically');
        await run(`document.querySelector('.ctx-menu').dispatchEvent(new WheelEvent('wheel', { bubbles: true }))`);
        assert.equal(await run("!!document.querySelector('.ctx-menu')"), true, 'wheel inside the menu does not dismiss it');
        await run("document.querySelector('.ctx-menu').scrollTop = 500");
        assert.ok(await run("document.querySelector('.ctx-menu').scrollTop > 0"));
        await run("document.querySelector('.ctx-group button').click()");
        assert.equal(await run('window.menuChoice'), 0);
        assert.equal(await run("!!document.querySelector('.ctx-menu')"), false);
        win.webContents.enableDeviceEmulation({
            screenPosition: 'desktop', screenSize: { width: 200, height: 240 },
            viewSize: { width: 200, height: 240 }, deviceScaleFactor: 1, scale: 1,
        });
        await flushClose();
        await run('window.openTestMenu(); true');
        await run("document.querySelector('.ctx-menu > button').click()");
        assert.equal(await run(`(() => {
      const r = document.querySelector('.ctx-menu').getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    })()`), true, 'folded menus also fit very small screens');
        await run('window.closeTestMenu(); true');
        console.log('measure editor tests passed: two octaves, beat toggles, numerator changes, and cancellation');
        console.log('preferences controls passed: categories, keyboard navigation, drafts, live preview, Cancel, Reset, persistence, extremes, and storage errors');
        console.log('wood theme tests passed: neutral surfaces, dark textured grain, and preserved signal colors');
        app.exit(0);
    } catch (err) {
        console.error(err);
        app.exit(1);
    } finally {
        server?.close();
    }
});
