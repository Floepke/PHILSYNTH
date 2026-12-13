import { FONT, WEIGHT, fontSize } from '../font.js';
import { circlePoint, defaultVowels, VOWEL_NAMES, vowelWeights, vowelBands } from './formantmap.js';

export function createFormantView(entry, api) {
    const el = document.createElement('div');
    el.className = 'formant-view';
    el.dataset.editorTitle = 'Vowel circle';
    const tools = document.createElement('div');
    tools.className = 'formant-tools';
    const button = (text, action) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.addEventListener('click', action);
        return b;
    };
    let editing = false;
    let selected = 0;
    let vals = { ...entry.values };
    let points = entry.state.points.map((p) => [...p]);
    let drag = null;
    const play = button('XY position', () => { editing = false; updateTools(); draw(); });
    const edit = button('Vowel position', () => { editing = true; updateTools(); draw(); });
    const reset = button('Reset vowels', () => {
        api.beginEdit?.();
        setPoints(defaultVowels().points);
        api.endEdit?.();
    });
    tools.append(play, edit, reset);
    const box = document.createElement('div');
    box.className = 'wave-view formant-map';
    const cv = document.createElement('canvas');
    cv.setAttribute('role', 'img');
    cv.title = 'XY position: drag the white cursor. Vowel position: drag a vowel, or select its letter and drag in the circle.';
    box.append(cv);
    const letters = document.createElement('div');
    letters.className = 'formant-tools';
    const vowelButtons = VOWEL_NAMES.map((name, i) => button(name, () => {
        selected = i;
        editing = true;
        updateTools();
        draw();
    }));
    letters.append(...vowelButtons);
    const hint = document.createElement('p');
    hint.className = 'hint';
    const readout = document.createElement('p');
    readout.className = 'hint formant-readout';
    el.append(tools, box, letters, hint, readout);
    const g = cv.getContext('2d');
    const weights = new Float64Array(5);
    const bands = new Float64Array(15);

    const updateTools = () => {
        play.setAttribute('aria-pressed', String(!editing));
        edit.setAttribute('aria-pressed', String(editing));
        vowelButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(editing && selected === i)));
        hint.textContent = editing
            ? 'Drag a vowel to rearrange it. For overlapping vowels, select a letter above first. Drag empty space to place the selected vowel.'
            : 'Drag anywhere in the circle to play. X and Y can also be driven by controllers. Select Edit vowels to rearrange the map.';
    };
    const layout = () => ({ x: cv.clientWidth / 2, y: cv.clientHeight / 2, r: Math.max(1, Math.min(cv.clientWidth, cv.clientHeight) / 2 - 22) });
    const draw = () => {
        const w = cv.clientWidth, h = cv.clientHeight;
        if (!w || !h) return;
        const dpr = window.devicePixelRatio || 1;
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
            cv.width = Math.round(w * dpr);
            cv.height = Math.round(h * dpr);
        }
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, h);
        const L = layout();
        const xy = circlePoint(vals.x, vals.y);
        const px = L.x + xy[0] * L.r, py = L.y - xy[1] * L.r;
        vowelWeights(points, vals.x, vals.y, vals.focus, weights);
        g.lineWidth = 1;
        for (const radius of [0.5, 1]) {
            g.beginPath();
            g.arc(L.x, L.y, L.r * radius, 0, Math.PI * 2);
            g.strokeStyle = radius === 1 ? '#73737d' : '#363640';
            g.stroke();
        }
        g.strokeStyle = '#363640';
        g.beginPath();
        g.moveTo(L.x - L.r, L.y); g.lineTo(L.x + L.r, L.y);
        g.moveTo(L.x, L.y - L.r); g.lineTo(L.x, L.y + L.r);
        g.stroke();
        for (let i = 0; i < 5; i++) {
            const x = L.x + points[i][0] * L.r, y = L.y - points[i][1] * L.r;
            g.strokeStyle = api.color;
            g.globalAlpha = 0.1 + weights[i] * 0.65;
            g.lineWidth = 1 + weights[i] * 3;
            g.beginPath(); g.moveTo(px, py); g.lineTo(x, y); g.stroke();
            g.globalAlpha = 1;
            g.beginPath(); g.arc(x, y, 11, 0, Math.PI * 2);
            g.fillStyle = editing && selected === i ? '#fff' : api.color;
            g.fill();
            g.strokeStyle = '#17171b'; g.lineWidth = 1; g.stroke();
            g.font = `${WEIGHT} ${fontSize(11)}px ${FONT}`;
            g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#17171b';
            g.fillText(VOWEL_NAMES[i], x, y);
        }
        g.strokeStyle = '#fff';
        g.lineWidth = 2;
        g.beginPath(); g.arc(px, py, 7, 0, Math.PI * 2); g.stroke();
        g.beginPath();
        g.moveTo(px - 11, py); g.lineTo(px + 11, py);
        g.moveTo(px, py - 11); g.lineTo(px, py + 11); g.stroke();
        vowelButtons.forEach((b, i) => { b.textContent = `${VOWEL_NAMES[i]} ${Math.round(weights[i] * 100)}%`; });
        vowelBands(weights, vals.character, vals.shift, vals.bandwidth, bands);
        readout.textContent = `Target F1-F5: ${Array.from({ length: 5 }, (_, i) => Math.round(bands[i * 3])).join(' / ')} Hz`;
        cv.setAttribute('aria-label', `Vowel map. X ${Math.round(xy[0] * 100)}%, Y ${Math.round(xy[1] * 100)}%. ${vowelButtons.map((b) => b.textContent).join(', ')}`);
    };
    const setPoints = (next) => {
        points = next.map((p) => [...p]);
        api.setState({ points });
        draw();
    };
    const position = (ev) => {
        const rect = cv.getBoundingClientRect();
        const L = layout();
        return { x: (ev.clientX - rect.left - L.x) / L.r, y: (L.y - ev.clientY + rect.top) / L.r };
    };
    const apply = (ev) => {
        const p = position(ev);
        const xy = circlePoint(p.x, p.y);
        if (drag.editing) {
            const next = points.map((p) => [...p]);
            next[drag.vowel] = xy;
            setPoints(next);
        } else {
            api.setParam('x', +xy[0].toFixed(4));
            api.setParam('y', +xy[1].toFixed(4));
        }
    };
    cv.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || drag) return;
        const p = position(ev);
        if (Math.hypot(p.x, p.y) > 1 + 12 / layout().r) return;
        if (editing) {
            const hit = points.map((point, i) => ({ i, d: Math.hypot(point[0] - p.x, point[1] - p.y) * layout().r }))
                .filter((point) => point.d <= 13);
            if (hit.length && !hit.some((point) => point.i === selected)) selected = hit.sort((a, b) => a.d - b.d)[0].i;
        }
        ev.preventDefault();
        cv.setPointerCapture(ev.pointerId);
        api.beginEdit?.();
        drag = { editing, vowel: selected, pointerId: ev.pointerId };
        updateTools();
        apply(ev);
    });
    cv.addEventListener('pointermove', (ev) => {
        if (drag?.pointerId === ev.pointerId) apply(ev);
    });
    const end = (ev) => {
        if (!drag || drag.pointerId !== ev.pointerId) return;
        drag = null;
        api.endEdit?.();
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('lostpointercapture', end);
    new ResizeObserver(draw).observe(cv);
    updateTools();
    return {
        el,
        refresh(values) {
            vals = { ...values };
            points = entry.state.points.map((p) => [...p]);
            draw();
        },
    };
}
