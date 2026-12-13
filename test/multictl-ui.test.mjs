// Run on Linux: xvfb-run -a node_modules/.bin/electron test/multictl-ui.test.mjs
import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false });
    try {
        const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
        const html = `<style>${css}</style><div class="mc-target" style="width:270px">
          <div class="mc-route"><select class="mc-select">
            <option>1 · X</option><option>23 · Waveform Interpolation Controller</option>
          </select><div class="ctl mc-mini">Min</div><div class="ctl mc-mini">Max</div></div>
        </div>`;
        await win.loadURL(`data:text/html,${encodeURIComponent(html)}`);
        const sizes = await win.webContents.executeJavaScript(`(() => {
          const row = document.querySelector('.mc-route');
          const select = row.querySelector('select');
          const ctx = document.createElement('canvas').getContext('2d');
          const measure = () => {
            ctx.font = getComputedStyle(select).font;
            return { width: select.getBoundingClientRect().width, text: ctx.measureText(select.selectedOptions[0].text).width };
          };
          const short = measure();
          select.selectedIndex = 1;
          const long = measure();
          document.documentElement.style.setProperty('--font-scale', '1.5');
          const enlarged = measure();
          const minis = [...row.querySelectorAll('.mc-mini')].map((e) => e.getBoundingClientRect().width);
          const overflow = row.scrollWidth > row.clientWidth;
          row.scrollLeft = row.scrollWidth;
          return { short, long, enlarged, minis, overflow, scrolled: row.scrollLeft > 0 };
        })()`);
        for (const size of [sizes.short, sizes.long, sizes.enlarged]) {
            assert.ok(size.width >= size.text + 20, 'selected text and picker icon fit');
        }
        assert.ok(sizes.long.width > sizes.short.width, 'the dropdown grows for longer selections');
        assert.ok(sizes.enlarged.width > sizes.long.width, 'the dropdown grows with the font');
        assert.ok(sizes.minis.every((width) => width >= 115), 'range controllers remain usable');
        assert.ok(sizes.overflow && sizes.scrolled, 'narrow cards scroll to reveal the range controls');
        console.log('MULTICTL dropdown layout tests passed');
        app.exit(0);
    } catch (err) {
        console.error(err);
        app.exit(1);
    }
});
