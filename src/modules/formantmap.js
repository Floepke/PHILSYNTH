// Five-formant starting recipes: Csound Appendix D (bass and soprano).
// Each band is [frequency Hz, level dB, bandwidth Hz].
export const VOWEL_NAMES = ['A', 'E', 'I', 'O', 'U'];
const VOICES = [
    [
        [[600, 0, 60], [1040, -7, 70], [2250, -9, 110], [2450, -9, 120], [2750, -20, 130]],
        [[400, 0, 40], [1620, -12, 80], [2400, -9, 100], [2800, -12, 120], [3100, -18, 120]],
        [[250, 0, 60], [1750, -30, 90], [2600, -16, 100], [3050, -22, 120], [3340, -28, 120]],
        [[400, 0, 40], [750, -11, 80], [2400, -21, 100], [2600, -20, 120], [2900, -40, 120]],
        [[350, 0, 40], [600, -20, 60], [2400, -32, 100], [2675, -28, 120], [2950, -36, 120]],
    ],
    [
        [[800, 0, 80], [1150, -6, 90], [2900, -32, 120], [3900, -20, 130], [4950, -50, 140]],
        [[350, 0, 60], [2000, -20, 100], [2800, -15, 120], [3600, -40, 150], [4950, -56, 200]],
        [[270, 0, 60], [2140, -12, 90], [2950, -26, 100], [3900, -26, 120], [4950, -44, 120]],
        [[450, 0, 40], [800, -11, 80], [2830, -22, 100], [3800, -22, 120], [4950, -50, 120]],
        [[325, 0, 50], [700, -16, 60], [2700, -35, 170], [3800, -40, 180], [4950, -60, 200]],
    ],
];

export function circlePoint(x, y) {
    const r = Math.max(1, Math.hypot(x, y));
    return [x / r, y / r];
}

export function defaultVowels() {
    return { points: VOWEL_NAMES.map((_, i) => {
        const angle = Math.PI / 2 - i * Math.PI * 2 / 5;
        return [Math.cos(angle), Math.sin(angle)];
    }) };
}

export function formantState(state) {
    if (state == null) return defaultVowels();
    if (!Array.isArray(state.points) || state.points.length !== 5) throw new Error('FORMANT needs five vowel positions');
    return { points: state.points.map((p) => {
        if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) throw new Error('Invalid FORMANT vowel position');
        return circlePoint(p[0], p[1]);
    }) };
}

export function vowelWeights(points, x, y, focus, out = new Float64Array(5)) {
    [x, y] = circlePoint(x, y);
    let nearest = Infinity;
    for (let i = 0; i < 5; i++) {
        out[i] = (points[i][0] - x) ** 2 + (points[i][1] - y) ** 2;
        nearest = Math.min(nearest, out[i]);
    }
    let sum = 0;
    for (let i = 0; i < 5; i++) {
        // A small soft core keeps weights continuous even when markers coincide.
        out[i] = ((nearest + 0.000625) / (out[i] + 0.000625)) ** (focus / 2);
        sum += out[i];
    }
    for (let i = 0; i < 5; i++) out[i] /= sum;
    return out;
}

export function vowelBands(weights, character, shift, bandwidth, out = new Float64Array(15)) {
    const ratio = 2 ** (shift / 12);
    for (let band = 0; band < 5; band++) {
        let logF = 0, db = 0, logBw = 0;
        for (let vowel = 0; vowel < 5; vowel++) {
            const a = VOICES[0][vowel][band];
            const b = VOICES[1][vowel][band];
            const w = weights[vowel];
            logF += w * (Math.log(a[0]) * (1 - character) + Math.log(b[0]) * character);
            db += w * (a[1] * (1 - character) + b[1] * character);
            logBw += w * (Math.log(a[2]) * (1 - character) + Math.log(b[2]) * character);
        }
        out[band * 3] = Math.exp(logF) * ratio;
        out[band * 3 + 1] = 10 ** (db / 20);
        out[band * 3 + 2] = Math.exp(logBw) * ratio * bandwidth;
    }
    return out;
}
