import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const output = await mkdtemp(join(tmpdir(), 'philsynth-pages-'));
try {
    for (const version of ['old-release', 'new-release']) {
        execFileSync(process.execPath, ['build-pages.mjs', version, output]);
        const html = await readFile(join(output, 'index.html'), 'utf8');
        const base = `assets/${version}/`;
        assert.ok(html.includes(`src="${base}src/main.js"`));
        assert.ok(html.includes(`href="${base}style.css"`));
        assert.ok(html.includes(`href="${base}src/icon.svg"`));
        assert.ok(html.includes(`href="${base}src/icon.png"`), 'Apple Home Screen icon is versioned');
        assert.ok(html.includes('href="manifest.webmanifest"'), 'web manifest stays at the site root');
        assert.ok(html.includes('name="apple-mobile-web-app-capable" content="yes"'));
        const webManifest = JSON.parse(await readFile(join(output, 'manifest.webmanifest'), 'utf8'));
        assert.equal(webManifest.display, 'standalone');
        assert.equal(webManifest.id, './');
        assert.equal(webManifest.start_url, './');
        assert.equal(webManifest.scope, './');
        assert.deepEqual(webManifest.icons.map((icon) => icon.sizes), ['192x192', '512x512']);
        const manifestUrl = new URL('manifest.webmanifest', 'https://example.com/MODSYNTH/');
        assert.equal(new URL(webManifest.start_url, manifestUrl).href, 'https://example.com/MODSYNTH/');
        for (const icon of webManifest.icons) {
            assert.ok(icon.src.startsWith(base), 'manifest icons use the current deployment');
            assert.ok((await stat(join(output, icon.src))).isFile(), `${icon.src} exists`);
        }
        assert.ok(!html.includes('src="src/main.js"'), 'no unversioned module entry point');
        for (const path of ['src/main.js', 'src/engine.worklet.js', 'src/dsp/modsynth.wasm',
            'src/spectrumanalyserpanel.js', 'src/exportworker.js', 'style.css',
            'node_modules/wasm-media-encoders/dist/esnext/index.mjs']) {
            assert.ok((await stat(join(output, base, path))).isFile(), `${path} resolves within the deployment version`);
        }
        assert.equal(await readFile(join(output, base, 'src/main.js'), 'utf8'),
            await readFile(new URL('../src/main.js', import.meta.url), 'utf8'));
        const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
        assert.deepEqual(JSON.parse(await readFile(join(output, base, 'package.json'), 'utf8')),
            { version: manifest.version }, 'each deployment carries its app version');
    }
    assert.ok((await stat(join(output, '.nojekyll'))).isFile());
    assert.equal(await readFile(join(output, 'coi-sw.js'), 'utf8'),
        await readFile(new URL('../coi-sw.js', import.meta.url), 'utf8'), 'isolation service worker at the site root');
    assert.ok((await readFile(join(output, 'index.html'), 'utf8')).includes("register('coi-sw.js')"));
} finally {
    await rm(output, { recursive: true, force: true });
}
console.log('Versioned Pages deployment tests passed');
