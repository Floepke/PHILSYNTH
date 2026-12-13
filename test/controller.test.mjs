// Run: node test/controller.test.mjs   (panel controller: snapping to fixed values)
import assert from 'node:assert/strict';

class Element extends EventTarget {
    constructor() {
        super();
        const props = {};
        const classes = new Set();
        this.children = [];
        this.attributes = {};
        this.isConnected = true;
        this.props = props;
        this.classes = classes;
        this.style = { setProperty: (k, v) => { props[k] = String(v); } };
        this.classList = {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
            contains: (c) => classes.has(c),
        };
    }
    append(...c) { this.children.push(...c); }
    setAttribute(k, v) { this.attributes[k] = v; }
    setPointerCapture() {}
    hasPointerCapture() { return false; }
    getBoundingClientRect() { return { width: 100 }; }
}
const dialogElements = Object.fromEntries([
    'controller-value-dialog', 'controller-value-title', 'controller-value-input',
    'controller-value-range', 'controller-value-preview',
].map((id) => [id, new Element()]));
const valueInput = dialogElements['controller-value-input'];
Object.defineProperty(valueInput, 'valueAsNumber', { get() { return this.value === '' ? NaN : Number(this.value); } });
valueInput.select = () => {};
const valueDialog = dialogElements['controller-value-dialog'];
valueDialog.showModal = () => { valueDialog.open = true; };
valueDialog.close = (result = '') => {
    valueDialog.open = false;
    valueDialog.returnValue = result;
    valueDialog.dispatchEvent(new Event('close'));
};
valueDialog.querySelector = () => ({ value: 'ok' });
valueInput.form = { requestSubmit: () => {
    const n = valueInput.valueAsNumber;
    if (Number.isFinite(n) && n >= valueInput.min && n <= valueInput.max) valueDialog.close('ok');
} };
globalThis.document = { createElement: () => new Element(), getElementById: (id) => dialogElements[id] };
globalThis.window = new EventTarget();

const { createController } = await import('../src/controller.js');
const { toNorm } = await import('../src/params.js');
const { CONTROLLER_COLORS, controllerColor } = await import('../src/controllercolors.js');
const { getModule } = await import('../src/modules/index.js');
const { lfoRateHz, SYNCED_FREQS } = await import('../src/modules/lfo.dsp.js');

const fire = (el, type, props = {}) => {
    const e = new Event(type, { cancelable: true });
    const { timeStamp = 0, ...rest } = props;
    Object.defineProperty(e, 'timeStamp', { value: timeStamp });
    Object.assign(e, { button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: 0, deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, altKey: false, ctrlKey: false, ...rest });
    el.dispatchEvent(e);
    return e;
};

{
    const lab = (hex) => {
        const [r, g, b] = [1, 3, 5].map((i) => {
            const v = parseInt(hex.slice(i, i + 2), 16) / 255;
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
        const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
        const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
    };
    assert.equal(CONTROLLER_COLORS.length, 16);
    for (let i = 0; i < CONTROLLER_COLORS.length; i++) {
        for (let j = 0; j < i; j++) {
            const a = lab(CONTROLLER_COLORS[i].color), b = lab(CONTROLLER_COLORS[j].color);
            assert.ok(Math.hypot(...a.map((v, k) => v - b[k])) >= 0.11, `groups ${i} and ${j} are perceptually separated`);
        }
    }
    const param = { label: 'Color', min: 0, max: 1, controllerGroup: 15 };
    const ctl = createController(param, { index: 0, value: 0, format: String, onInput() {} });
    assert.equal(ctl.el.props['--controller-color'], CONTROLLER_COLORS[15].color);
    assert.equal(controllerColor(undefined), CONTROLLER_COLORS[0].color);
    assert.equal(controllerColor(16), CONTROLLER_COLORS[0].color);
    for (const type of ['OSC', 'OPERATOR', 'SAMPLER', 'SPECTRA', 'WAVETABLE', 'IMAGESAMPLER', 'ADSR']) {
        const params = getModule(type).params;
        for (const id of ['attack', 'decay', 'sustain', 'release', 'atkCurve', 'decCurve', 'relCurve']) {
            assert.equal(params.find((p) => p.id === id).controllerGroup, 1, `${type}.${id} belongs to the ADSR group`);
        }
    }
}

{
    const p = getModule('RECORDER').params.find((p) => p.id === 'lane');
    let lane = 12;
    const ctl = createController(p, { index: 1, value: lane, format: String, onInput: (v) => { lane = v; } });
    const wheel = fire(ctl.el, 'wheel', { deltaY: -100, timeStamp: 1000 });
    assert.equal(lane, 12, 'wheel over a controller no longer changes its value');
    assert.equal(wheel.defaultPrevented, false, 'wheel bubbles through to scroll the controller panel');
    const buttons = ctl.el.children.find((el) => el.className === 'ctl-buttons').children;
    fire(buttons[1], 'click');
    assert.equal(lane, 13, 'increase button advances exactly one custom step');
    fire(buttons[0], 'click');
    assert.equal(lane, 12, 'decrease button reverses one custom step');
}

for (const type of ['LFO', 'VIBRATO']) {
    const p = getModule(type).params.find((x) => x.id === 'freq');
    const values = { unit: 0, freq: 1 };
    const got = [];
    const ctl = createController(p, { index: 0, value: values.freq, values: () => values, format: String, onInput: (v) => { values.freq = v; got.push(v); } });
    const { el } = ctl;
    assert.equal(el.classes.has('ticked'), false, `${type}: Hz is continuous`);
    fire(el, 'pointerdown', { clientX: 0 });
    fire(el, 'pointermove', { clientX: 3 });
    fire(el, 'pointerup');
    assert.ok(!SYNCED_FREQS.includes(values.freq), `${type}: Hz drag is free`);

    // synced unit: ticks at every note value, drags and wheel clicks land on them
    values.unit = 1;
    values.freq = 1;
    ctl.show(values.freq);
    assert.equal(el.classes.has('ticked'), true, `${type}: synced shows ticks`);
    assert.equal(el.props['--tick-pos'].split(',').length, SYNCED_FREQS.length);
    fire(el, 'pointerdown', { clientX: 0 });
    const dragDistance = 100 * (toNorm(p, 0.25) - toNorm(p, values.freq));
    for (let x = 1; x <= 40; x++) {
        fire(el, 'pointermove', { clientX: dragDistance * x / 40 });
        assert.ok(SYNCED_FREQS.includes(values.freq), `${type}: drag snaps (${values.freq})`);
    }
    fire(el, 'pointerup');
    const i = SYNCED_FREQS.indexOf(values.freq);
    assert.ok(i > 0 && i < SYNCED_FREQS.length - 1, `${type}: dragged to an inner value (${values.freq})`);
    const buttons = el.children.find((el) => el.className === 'ctl-buttons').children;
    fire(buttons[1], 'click');
    assert.equal(values.freq, SYNCED_FREQS[i + 1], `${type}: increase button = next note value`);
    fire(buttons[0], 'click');
    fire(buttons[0], 'click');
    assert.equal(values.freq, SYNCED_FREQS[i - 1]);
    // every snapped value plays its own note value
    const rates = SYNCED_FREQS.map((f) => lfoRateHz(f, 1, 120));
    assert.equal(new Set(rates).size, SYNCED_FREQS.length);

    // back to Hz: continuous again
    values.unit = 0;
    ctl.show(values.freq);
    assert.equal(el.classes.has('ticked'), false);
}
{
    const p = getModule('MULTIMIDI').params.find((x) => x.id === 'drift');
    let value = 6;
    const ctl = createController(p, { index: 0, value, format: p.format, onInput: (v) => { value = v; } });
    const buttons = ctl.el.children.find((el) => el.className === 'ctl-buttons').children;
    fire(buttons[1], 'click');
    assert.equal(value, 6.0001, 'Drift: increase preserves wheelStep (0.01 cent)');
    fire(buttons[0], 'click');
    assert.equal(value, 6, 'Drift: decrease preserves wheelStep (0.01 cent)');
    value = p.max;
    ctl.show(value);
    fire(buttons[1], 'click');
    assert.equal(value, p.max, 'Drift cannot increase above 1200 cents');
}
{
    const p = getModule('IMAGESAMPLER').params.find((x) => x.id === 'resolution');
    let value = p.default;
    const ctl = createController(p, {
        index: 0, value, format: p.format,
        onInput: (v) => { value = p.normalize(v); ctl.show(value); },
    });
    const [down, up] = ctl.el.children.find((el) => el.className === 'ctl-buttons').children;
    fire(up, 'click');
    assert.equal(value, 65, 'Resolution increases by one point');
    fire(down, 'click');
    assert.equal(value, 64, 'Resolution decreases by one point');
    for (const [start, button, expected] of [
        [p.min, down, p.min], [p.min, up, p.min + 1],
        [p.max, up, p.max], [p.max, down, p.max - 1],
    ]) {
        value = start;
        ctl.show(value);
        fire(button, 'click');
        assert.equal(value, expected, 'Resolution steps and clamps at its limits');
    }
}
{
    const p = { label: 'Amount', min: 0, max: 100, default: 50 };
    let value = p.default;
    const ctl = createController(p, { index: 0, value, format: String, onInput: (v) => { value = v; } });
    const buttons = ctl.el.children.find((el) => el.className === 'ctl-buttons').children;
    fire(buttons[1], 'click');
    assert.equal(value, 50.01, '0..100 controllers increment by 0.01');
    fire(buttons[0], 'click');
    assert.equal(value, 50);
}
{
    const p = { label: 'Amount', min: 0, max: 100, default: 25, step: 0.01 };
    let value = 50;
    let begins = 0;
    let ends = 0;
    const ctl = createController(p, {
        index: 0, value, format: String, onInput: (v) => { value = v; },
        onBegin: () => begins++, onEnd: () => ends++,
    });
    const rightDown = () => fire(ctl.el, 'pointerdown', { button: 2, buttons: 2 });
    const rightMove = (x, y = 0, extra = {}) => fire(ctl.el, 'pointermove', { button: -1, buttons: 2, clientX: x, clientY: y, ...extra });
    const rightUp = (x = 0, y = 0) => fire(ctl.el, 'pointerup', { button: 2, buttons: 0, clientX: x, clientY: y });

    rightDown();
    rightMove(2);
    assert.equal(value, 50, 'movement below 3 px does not adjust');
    rightUp(2);
    assert.equal(value, 25, 'right-click resets on release');
    assert.equal(begins, 1);
    assert.equal(ends, 1, 'reset is one undo gesture');

    ctl.show(value = 50);
    rightDown();
    rightMove(3);
    assert.equal(value, 50.3, '3 px starts a fine drag including the initial movement');
    rightMove(10);
    rightUp(10);
    assert.equal(value, 51, 'right-drag does not reset');

    ctl.show(value = 50);
    rightDown();
    rightMove(0, 3);
    rightUp(0, 3);
    assert.equal(value, 50, 'vertical movement also counts toward the drag threshold');
    rightDown();
    rightMove(10, 0, { altKey: true });
    assert.equal(value, 50.1, 'Alt makes right-drag extra fine');
    rightUp(10);

    ctl.show(value = 50);
    rightDown();
    rightUp(3);
    assert.equal(value, 50.3, 'release position counts even without a move event');
    rightDown();
    fire(ctl.el, 'pointercancel', { button: 2, buttons: 0 });
    assert.equal(value, 50.3, 'cancel does not reset');
    rightDown();
    fire(window, 'blur');
    assert.equal(value, 50.3, 'blur does not reset');
    rightDown();
    rightMove(1, 0, { buttons: 0 });
    assert.equal(value, 50.3, 'a lost release does not reset');
    assert.equal(fire(ctl.el, 'contextmenu', { button: 2 }).defaultPrevented, true);
}
{
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const timers = new Map();
    let nextTimer = 0;
    globalThis.setTimeout = (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; };
    globalThis.clearTimeout = (id) => timers.delete(id);
    const tick = (expectedDelay) => {
        assert.equal(timers.size, 1);
        const [id, timer] = timers.entries().next().value;
        assert.equal(timer.delay, expectedDelay);
        timers.delete(id);
        timer.fn();
    };
    try {
        const p = { label: 'Amount', min: 0, max: 100, step: 0.01 };
        let value = 50;
        let begins = 0;
        let ends = 0;
        const ctl = createController(p, {
            index: 0, value, format: String, onInput: (v) => { value = v; },
            onBegin: () => begins++, onEnd: () => ends++,
        });
        const [down, up] = ctl.el.children.find((el) => el.className === 'ctl-buttons').children;
        fire(up, 'pointerdown');
        assert.equal(value, 50.01, 'press steps immediately');
        tick(350);
        tick(50);
        assert.equal(value, 50.03, 'holding repeats the configured step');
        fire(up, 'pointerup');
        fire(up, 'click', { detail: 1 });
        assert.equal(value, 50.03, 'pointer release does not add another step');
        assert.equal(timers.size, 0, 'release cancels repeat');
        assert.equal(begins, 1);
        assert.equal(ends, 1, 'a hold is one undo gesture');

        fire(down, 'pointerdown');
        tick(350);
        fire(window, 'blur');
        assert.equal(value, 50.01, 'holding decrease repeats in the other direction');
        assert.equal(timers.size, 0, 'window blur cancels repeat');
        assert.equal(ends, 2);

        fire(up, 'pointerdown');
        p.disabled = true;
        ctl.show(value);
        assert.equal(timers.size, 0, 'disabling a controller cancels repeat');
        assert.equal(ends, 3);
        p.disabled = false;
        ctl.show(value);
        fire(up, 'click', { detail: 0 });
        assert.equal(value, 50.03, 'non-pointer button activation still steps once');
    } finally {
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
    }
}
{
    let locked = true;
    const got = [];
    let begins = 0;
    const p = {
        label: 'Instances', min: 1, default: 1, step: 1,
        get max() { return locked ? 1 : 16; },
        get disabled() { return locked; },
        disabledReason: 'Instances are managed by a parent PATCH',
    };
    const ctl = createController(p, {
        index: 1, value: 1, format: String, onInput: (v) => got.push(v), onBegin: () => begins++,
    });
    assert.equal(ctl.el.attributes['aria-disabled'], true);
    assert.match(ctl.el.title, /parent PATCH/);
    fire(ctl.el, 'pointerdown', { clientX: 0 });
    fire(ctl.el, 'pointermove', { clientX: 100 });
    fire(ctl.el, 'pointerup');
    fire(ctl.el, 'wheel', { deltaY: -100, timeStamp: 1000 });
    fire(ctl.el, 'dblclick');
    assert.deepEqual(got, [], 'locked sliders ignore drag, wheel and reset');
    assert.equal(begins, 0, 'locked sliders do not start undo gestures');
    locked = false;
    ctl.show(1);
    assert.equal(ctl.el.attributes['aria-disabled'], false);
    assert.equal(ctl.el.attributes['aria-valuemax'], 16);
    const buttons = ctl.el.children.find((el) => el.className === 'ctl-buttons').children;
    fire(buttons[1], 'click');
    assert.deepEqual(got, [2], 'unlocked slider accepts input again');
}
{
    const p = { label: 'Mix', min: 0, max: 1, step: 0.01, default: 0 };
    const got = [];
    let begins = 0, ends = 0;
    const ctl = createController(p, {
        index: 0, value: 0.5, format: v => `${v * 100}%`, onInput: v => got.push(v),
        onBegin: () => begins++, onEnd: () => ends++,
    });
    fire(ctl.el, 'dblclick');
    assert.equal(valueDialog.open, true);
    assert.equal(valueInput.value, 0.5);
    assert.equal(dialogElements['controller-value-preview'].textContent, 'Display: 50%');
    valueInput.value = '0.734';
    fire(valueInput, 'input');
    valueDialog.close('ok');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(got, [0.73], 'manual values use controller step quantization');
    assert.equal(begins, 1);
    assert.equal(ends, 1, 'manual value is one undo gesture');

    fire(ctl.el, 'dblclick');
    valueInput.value = '0.2';
    assert.ok(fire(valueDialog, 'keydown', { key: 'Enter' }).defaultPrevented);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(got, [0.73, 0.2], 'Enter applies the entered value');

    fire(ctl.el, 'dblclick');
    valueInput.value = '2';
    fire(valueDialog, 'keydown', { key: 'Enter' });
    assert.equal(valueDialog.open, true, 'Enter keeps invalid input open');
    assert.ok(fire(valueDialog, 'keydown', { key: 'Escape' }).defaultPrevented);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(got, [0.73, 0.2], 'Escape cancels without applying invalid input');

    fire(ctl.el, 'dblclick');
    valueInput.value = '0.4';
    ctl.el.isConnected = false;
    valueDialog.close('ok');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(got, [0.73, 0.2], 'a removed controller cannot modify another module');
}
{
    const p = { label: 'Synced', min: 1, max: 8, snapValues: () => [1, 2, 4, 8] };
    const got = [];
    const ctl = createController(p, { index: 0, value: 1, format: String, onInput: v => got.push(v) });
    fire(ctl.el, 'dblclick');
    valueInput.value = '3.7';
    valueDialog.close('ok');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(got, [4], 'manual input respects current snap values');
}
console.log('controller tests passed');
