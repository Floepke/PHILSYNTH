import { barLines } from '../song.js';
import { FONT, WEIGHT, fontSize } from '../font.js';

export const GRID_MIN_PX = 30;
export const TIME_GRID = {
    color: '#111216',
    width: 4,
    beatDash: [12, 12],
    band: 'rgba(0, 0, 0, 0.10)',
};

export const beatsShown = (m, ppq) => Math.min(...m.map((x) => x.beat)) * ppq >= GRID_MIN_PX;

// Anchor thinning at the clip start so scrolling does not change which bars are visible.
export function spacedBars(m, from, t0, t1, ppq) {
    const out = [];
    let last = -Infinity;
    for (const b of barLines(null, Math.min(from, t0), t1, m)) {
        if ((b.t - last) * ppq < GRID_MIN_PX - 1e-9) continue;
        last = b.t;
        if (b.t >= t0 - 1e-7) out.push(b);
    }
    return out;
}

export function paintMeasureNumbers(g, bars, { yOf, left, right, background }) {
    g.font = `${WEIGHT} ${fontSize(40)}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    let labelY = -Infinity;
    for (const b of bars) {
        const y = Math.round(yOf(b.t)) + 0.5;
        if (y - labelY < 60) continue;
        labelY = y;
        const label = String(b.bar + 1);
        const x = (left + right) / 2;
        g.strokeStyle = background;
        g.lineWidth = 3;
        g.strokeText(label, x, y);
        g.fillStyle = TIME_GRID.color;
        g.fillText(label, x, y);
    }
}
