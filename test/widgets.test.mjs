import assert from 'node:assert/strict';
import { initWidgets } from '../src/widgets.js';

class Element extends EventTarget {
    constructor(tagName) {
        super();
        Object.assign(this, { tagName, children: [], attributes: {}, disabled: false, readOnly: false });
    }
    append(...children) { this.children.push(...children); }
    before(el) { this.wrapper = el; }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key] ?? null; }
    matches(selector) { return selector.split(', ').includes(this.tagName); }
    closest(selector) { return selector === 'dialog' && this.dialog ? this.dialog : null; }
    focus() { document.activeElement = this; }
    blur() { if (document.activeElement === this) document.activeElement = body; }
    select() { this.textSelected = true; }
}

class NumberInput extends Element {
    constructor({ step = '1', min = '0', max = '64', value = '1' } = {}) {
        super('input');
        Object.assign(this, { id: 'number', step, min, max, value, validity: { badInput: false }, title: '', labels: [{ textContent: 'Count' }] });
    }
    get value() { return this.current; }
    set value(value) { this.current = String(value); }
    get valueAsNumber() { return this.value === '' ? NaN : +this.value; }
    stepUp(steps) { this.value = Math.max(+this.min, Math.min(+this.max, +this.value + steps * (+this.step || 1))); }
    stepDown(steps) { this.stepUp(-steps); }
    reportValidity() { this.reportedInvalid = true; }
}

class Select extends Element {
    constructor() {
        super('select');
        this.index = 1;
        this.pickerCalls = 0;
        const select = this;
        this.options = Array.from({ length: 4 }, (_, index) => ({
            value: String(index), disabled: false, hidden: false,
            get selected() { return select.index === index; },
            set selected(value) { if (value) select.index = index; },
        }));
    }
    get selectedOptions() { return [this.options[this.index]]; }
    showPicker() { this.pickerCalls++; }
}

const body = new Element('body');
const canvas = new Element('canvas');
globalThis.document = { activeElement: canvas, createElement: (tag) => new Element(tag) };
const select = new Select();
const checkbox = new Element('input');
const integer = new NumberInput();
const time = new NumberInput({ step: 'any', max: '', value: '1.5' });
const root = { querySelectorAll: (selector) => selector === 'select' ? [select]
    : selector === 'input[type="checkbox"]' ? [checkbox] : [integer, time] };
initWidgets(root, { numberStep: () => 0.25 });
let clock = 0;
const fire = (el, type, { gap = 200, ...props } = {}) => { // gap: ms since the previous event (wheel clicks)
    const e = new Event(type, { cancelable: true });
    Object.defineProperty(e, 'timeStamp', { value: clock += gap });
    Object.assign(e, { button: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, ...props });
    el.dispatchEvent(e);
    return e;
};
const up = (input) => input.wrapper.children[1].children[0];
const down = (input) => input.wrapper.children[1].children[1];

checkbox.focus();
fire(checkbox, 'click', { detail: 1 });
await Promise.resolve();
assert.equal(document.activeElement, body, 'mouse-operated checkboxes release focus');
checkbox.focus();
fire(checkbox, 'click', { detail: 0 });
await Promise.resolve();
assert.equal(document.activeElement, checkbox, 'keyboard-operated checkboxes retain focus');
checkbox.dialog = {};
fire(checkbox, 'click', { detail: 1 });
await Promise.resolve();
assert.equal(document.activeElement, checkbox, 'dialog checkboxes retain focus');
checkbox.dialog = null;
canvas.focus();

// Native picker opens without the closed select taking focus, even if no value is changed.
assert.ok(fire(select, 'mousedown').defaultPrevented);
assert.equal(select.pickerCalls, 1);
assert.equal(document.activeElement, canvas);
fire(select, 'change');
assert.equal(document.activeElement, canvas);
const button = new Element('button');
button.focus();
fire(select, 'mousedown');
assert.equal(document.activeElement, body);
select.focus();
fire(select, 'keydown', { key: 'ArrowDown' });
fire(select, 'change');
assert.equal(document.activeElement, select, 'Tab/keyboard navigation retains focus');
const optionPress = new Event('mousedown', { cancelable: true });
Object.assign(optionPress, { button: 0 });
Object.defineProperty(optionPress, 'target', { value: { closest: () => select.options[0] } });
const pickerCalls = select.pickerCalls;
select.dispatchEvent(optionPress);
assert.equal(optionPress.defaultPrevented, false, 'customizable picker option clicks retain default selection');
assert.equal(select.pickerCalls, pickerCalls, 'clicking an option does not reopen the picker');

// Wheel skips unavailable options, clamps at both ends and emits both standard value events.
let inputs = 0;
let changes = 0;
select.addEventListener('input', () => inputs++);
select.addEventListener('change', () => changes++);
select.options[2].disabled = true;
canvas.focus();
assert.ok(fire(select, 'wheel', { deltaY: 100 }).defaultPrevented);
assert.equal(select.index, 3);
assert.equal(document.activeElement, canvas);
fire(select, 'wheel', { deltaY: 100 });
assert.equal(changes, 1);
fire(select, 'wheel', { deltaY: -100 });
assert.equal(select.index, 1);
fire(select, 'wheel', { deltaY: -300 });
assert.equal(select.index, 0);
assert.equal(changes, 3);
assert.equal(inputs, 3);
assert.equal(fire(select, 'wheel', { deltaY: 100, ctrlKey: true }).defaultPrevented, false);
select.disabled = true;
assert.equal(fire(select, 'wheel', { deltaY: 100 }).defaultPrevented, false);
select.disabled = false;
select.options[1].parentElement = { disabled: true };
fire(select, 'wheel', { deltaY: 100 });
assert.equal(select.index, 3);
select.options[1].parentElement.disabled = false;
select.options[1].hidden = true;
fire(select, 'wheel', { deltaY: -100 });
assert.equal(select.index, 0);
select.options[1].hidden = false;

// Accelerated browser deltas still move exactly one enabled option in either direction.
select.options[2].disabled = false;
for (const [deltaY, deltaMode] of [[200, 0], [300, 0], [6, 1], [9, 1], [2, 2]]) {
    select.index = 1;
    const before = changes;
    fire(select, 'wheel', { deltaY, deltaMode });
    assert.equal(select.index, 2, `one option down for delta ${deltaY}, mode ${deltaMode}`);
    fire(select, 'wheel', { deltaY: -deltaY, deltaMode });
    assert.equal(select.index, 1, `one option up for delta ${deltaY}, mode ${deltaMode}`);
    assert.equal(changes, before + 2, 'one change notification per scroll');
}
select.options[2].disabled = true;
select.index = 0;

// Small trackpad deltas accumulate rather than skipping entries on every event.
for (let i = 0; i < 5; i++) fire(select, 'wheel', { deltaY: 20, gap: 16 });
// One click delivered as a burst of notch-sized events (some Wayland setups) moves one option.
fire(select, 'wheel', { deltaY: 100 });
fire(select, 'wheel', { deltaY: 100, gap: 3 });
assert.equal(select.index, 3, 'a doubled wheel event does not skip an option (2 is disabled)');
fire(select, 'wheel', { deltaY: -100 });
assert.equal(select.index, 1);
assert.equal(select.index, 1);

// Mouse click does not focus a number. Double-click and Tab still allow explicit editing.
canvas.focus();
assert.ok(fire(integer, 'mousedown').defaultPrevented);
assert.equal(document.activeElement, canvas);
fire(integer, 'dblclick');
assert.equal(document.activeElement, integer);
assert.equal(integer.textSelected, true);
assert.equal(fire(integer, 'mousedown').defaultPrevented, false);
fire(integer, 'keydown', { key: 'Enter' });
assert.equal(document.activeElement, body);
integer.focus();
fire(integer, 'keydown', { key: 'Escape' });
assert.equal(document.activeElement, body);

// The larger custom arrows never submit a form or take focus and use native numeric bounds.
let countChanges = 0;
integer.addEventListener('change', () => countChanges++);
canvas.focus();
assert.equal(up(integer).type, 'button');
assert.equal(up(integer).tabIndex, -1);
assert.equal(up(integer).getAttribute('aria-label'), 'Increase Count');
assert.equal(integer.getAttribute('aria-label'), 'Count');
assert.ok(fire(up(integer), 'mousedown').defaultPrevented);
assert.ok(fire(up(integer), 'click').defaultPrevented);
assert.equal(integer.value, '2');
assert.equal(document.activeElement, canvas);
fire(down(integer), 'click');
assert.equal(integer.value, '1');
integer.value = '64';
fire(up(integer), 'click');
assert.equal(integer.value, '64');
assert.equal(countChanges, 2);
integer.value = '0';
fire(down(integer), 'click');
assert.equal(integer.value, '0');
integer.disabled = true;
fire(up(integer), 'click');
assert.equal(integer.value, '0');
integer.disabled = false;
integer.validity.badInput = true;
fire(up(integer), 'click');
assert.equal(integer.reportedInvalid, true);
assert.equal(integer.value, '0');
integer.validity.badInput = false;

// Free-form time fields step by the sequencer grid; wheel edits release stale text/button focus.
button.focus();
fire(time, 'wheel', { deltaY: -100 });
assert.equal(document.activeElement, body);
assert.equal(time.value, '1.75');
fire(down(time), 'click');
assert.equal(time.value, '1.5');
time.value = '';
fire(up(time), 'click');
assert.equal(time.value, '0.25');
time.value = '0.1';
fire(down(time), 'click');
assert.equal(time.value, '0');
time.readOnly = true;
fire(up(time), 'click');
assert.equal(time.value, '0');
assert.equal(fire(time, 'wheel', { deltaY: -100 }).defaultPrevented, false);

// A click on an open select closes it: the browser closes the list before the click arrives (as
// Chromium does), and the select must not open it again. Escape / a click elsewhere end the open
// state, so the next click opens it at once.
{
    const frames = [];
    globalThis.requestAnimationFrame = (f) => frames.push(f);
    const frame = () => frames.splice(0).forEach((f) => f());
    class OpenSelect extends Select {
        open = false;
        matches(selector) { return selector === ':open' ? this.open : super.matches(selector); }
        showPicker() { super.showPicker(); this.open = true; }
    }
    const s = new OpenSelect();
    initWidgets({ querySelectorAll: (q) => (q === 'select' ? [s] : []) });
    const press = () => fire(s, 'mousedown');
    press();
    assert.equal(s.open, true);
    frame();
    s.open = false; // the browser closes the list on the click on the select...
    assert.ok(press().defaultPrevented, '...which is not passed on to open the select');
    assert.equal(s.pickerCalls, 1, 'no new picker: the list stays closed');
    press();
    assert.equal(s.pickerCalls, 2, 'the next click opens it again');
    frame();
    s.open = false; // Escape or a click elsewhere
    frame();
    press();
    assert.equal(s.pickerCalls, 3, 'after it closed by itself, one click opens it');
    frame();
    // Chromium leaves it open until the click arrives: another auto popover shown closes the picker
    let closers = 0;
    const createElement = document.createElement;
    document.body = new Element('body');
    document.createElement = (tag) => Object.assign(new Element(tag), {
        style: {}, remove() {}, hidePopover() {},
        showPopover() { if (this.popover === 'auto') { closers++; s.open = false; } },
    });
    press();
    assert.equal(s.pickerCalls, 3);
    assert.deepEqual([s.open, closers], [false, 1], 'still open at the click: closed');
    press();
    assert.equal(s.pickerCalls, 4, 'and the next click opens it again');
    frame();
    s.open = false;
    frame();
    s.open = true; // opened from the keyboard: a click closes it too
    press();
    assert.deepEqual([s.pickerCalls, s.open, closers], [4, false, 2]);
    document.createElement = createElement;
    delete document.body;
    delete globalThis.requestAnimationFrame;
}

console.log('widget interaction tests passed');
