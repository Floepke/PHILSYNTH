import { T, VOWELS, qFromRes } from './filter.dsp.js';

const FREQUENCIES = [32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384];
const multiply = ([a, b], [c, d]) => [a * c - b * d, a * d + b * c];
const divide = ([a, b], [c, d]) => {
    const norm = c * c + d * d;
    return [(a * c + b * d) / norm, (b * c - a * d) / norm];
};

// Fully wet small-signal response at the selected cutoff: saturation and the moving LFO are not simulated.
export function filterResponseDb(values, frequency, sampleRate = 48000) {
    const { type = 0, slope = 1, cutoff = 1000, resonance = 0.1, gain = 0,
        vowel = 0, drive = 0, level = 1 } = values;
    const max = Math.min(20000, sampleRate * 0.45);
    const fc = Math.max(10, Math.min(max, cutoff));
    const w = 2 * Math.PI * Math.min(frequency, sampleRate * 0.499) / sampleRate;
    const wd = Math.tan(Math.PI * fc / sampleRate);
    const svf = (g, k, dry, band, low) => {
        const r = Math.tan(w / 2) / g;
        return divide([dry * (1 - r * r) + low, (dry * k + band) * r], [1 - r * r, k * r]);
    };
    let response = [1, 0];
    if (type <= T.HSHELF) {
        const A = Math.pow(10, gain / 40);
        const stages = type <= T.AP ? Math.min(4, (slope | 0) + 1) : 1;
        for (let stage = 0; stage < stages; stage++) {
            let k = stage < stages - 1 ? Math.SQRT2 :
                1 / (type === T.LSHELF || type === T.HSHELF ? 0.5 + resonance * 1.5 : qFromRes(resonance));
            let g = wd;
            if (type === T.BELL) k /= A;
            if (type === T.LSHELF) g /= Math.sqrt(A);
            if (type === T.HSHELF) g *= Math.sqrt(A);
            const weights = [
                [0, 0, 1], [1, -k, -1], [0, k, 0], [1, -k, 0],
                [-1, k, 2], [1, -2 * k, 0], [1, k * (A * A - 1), 0],
                [1, k * (A - 1), A * A - 1], [A * A, k * (1 - A) * A, 1 - A * A],
            ][type];
            response = multiply(response, svf(g, k, ...weights));
        }
    } else if (type === T.LADDER) {
        const pole = divide([1, 0], [1, Math.tan(w / 2) / wd]);
        const chain = multiply(multiply(pole, pole), multiply(pole, pole));
        const k = resonance * 4.2;
        response = divide(chain.map(v => v * (1 + k * 0.5)), [1 + k * chain[0], k * chain[1]]);
    } else if (type === T.FORMANT) {
        response = [0, 0];
        const vi = Math.max(0, Math.min(4, vowel));
        const i = Math.min(3, Math.floor(vi)), blend = vi - i;
        const k = 1 / (5 + resonance * 25);
        for (let band = 0; band < 3; band++) {
            const [f0, a0] = VOWELS[i][band], [f1, a1] = VOWELS[i + 1][band];
            const f = Math.min(max, f0 * Math.pow(f1 / f0, blend));
            const h = svf(Math.tan(Math.PI * f / sampleRate), k, 0, k, 0);
            const amplitude = 2 * (a0 + (a1 - a0) * blend);
            response[0] += h[0] * amplitude;
            response[1] += h[1] * amplitude;
        }
    } else {
        const delay = Math.min(Math.ceil(sampleRate / 10) + 2, sampleRate / fc);
        const whole = Math.floor(delay), fraction = delay - whole;
        const delayed = [
            (1 - fraction) * Math.cos(w * whole) + fraction * Math.cos(w * (whole + 1)),
            -(1 - fraction) * Math.sin(w * whole) - fraction * Math.sin(w * (whole + 1)),
        ];
        const feedback = (type === T.COMB_NEG ? -1 : 1) * resonance * 0.97;
        response = divide([1 - Math.abs(feedback), 0], [1 - feedback * delayed[0], -feedback * delayed[1]]);
    }
    const driveGain = 1 + drive * 9;
    const inputGain = drive > 1e-4 ? 1 + drive * (driveGain / Math.tanh(driveGain) - 1) : 1;
    return 20 * Math.log10(Math.max(1e-12, Math.hypot(
        response[0] * inputGain * level,
        response[1] * inputGain * level,
    )));
}

export function createFilterView(entry, { color, sampleRate = 48000 }) {
    const el = document.createElement('div');
    el.className = 'wave-view filter-view';
    el.setAttribute('data-editor-title', 'Frequency response');
    const cv = document.createElement('canvas');
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', 'Filter frequency response');
    cv.title = 'Fully wet static small-signal frequency response; Dry / wet does not affect the graph. Drive shows its small-signal gain; saturation and LFO motion are not shown.';
    el.append(cv);
    const g = cv.getContext('2d');
    let values = { ...entry.values };
    const draw = () => {
        const w = cv.clientWidth, h = cv.clientHeight;
        if (!w || !h) return;
        const dpr = window.devicePixelRatio || 1;
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, h);
        const left = 30, right = w - 12, top = 8, bottom = h - 26;
        if (right <= left || bottom <= top) return;
        const high = Math.min(22000, sampleRate * 0.49);
        const xOf = f => left + Math.log(f / 20) / Math.log(high / 20) * (right - left);
        const yOf = db => top + (24 - db) / 84 * (bottom - top);
        g.font = '9px system-ui, sans-serif';
        g.lineWidth = 1;
        g.textBaseline = 'middle';
        g.textAlign = 'right';
        for (const db of [-60, -36, -12, 0, 24]) {
            const y = yOf(db);
            g.strokeStyle = db === 0 ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.08)';
            g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
            g.fillStyle = '#aaa';
            g.fillText(String(db), left - 4, y);
        }
        let labelEnd = -Infinity;
        for (const f of FREQUENCIES) {
            if (f > high) continue;
            const x = xOf(f), label = f < 1000 ? String(f) : `${Math.round(f / 1024)}k`;
            g.strokeStyle = 'rgba(255,255,255,0.08)';
            g.beginPath(); g.moveTo(x, top); g.lineTo(x, bottom); g.stroke();
            const width = g.measureText(label).width;
            if (x - width / 2 < labelEnd + 3) continue;
            g.textAlign = 'center';
            g.fillStyle = '#aaa';
            g.fillText(label, x, h - 12);
            labelEnd = x + width / 2;
        }
        g.save();
        g.beginPath(); g.rect(left, top, right - left, bottom - top); g.clip();
        g.strokeStyle = color;
        g.lineWidth = 2;
        g.lineJoin = 'round';
        g.beginPath();
        for (let x = left; x <= right; x++) {
            const f = 20 * Math.pow(high / 20, (x - left) / (right - left));
            const y = yOf(filterResponseDb(values, f, sampleRate));
            if (x === left) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
        g.restore();
    };
    const observer = new ResizeObserver(draw);
    observer.observe(cv);
    return {
        el,
        refresh(v) { values = { ...v }; draw(); },
        destroy() { observer.disconnect(); },
    };
}
