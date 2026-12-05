import { hexToRgb } from './modcolor.js';

export const MODULE_COLOR_PALETTE = Object.freeze([
    '#e2726d', '#c5857d', '#e1897e', '#df9e93', '#fd8c7d', '#fc7659', '#ff8f51', '#e28c58',
    '#c99a70', '#d3a96a', '#c18d44', '#ab9f64', '#9b8c52', '#b08418', '#ae710f', '#bf7945',
    '#b16c55', '#d26a49', '#f95f24', '#eb3f06', '#c75d15', '#e16d08', '#fb7c01', '#f99603',
    '#df870a', '#d19a22', '#d2ae05', '#8e8205', '#a39d18', '#a8be1d', '#a3b46e', '#80854c',
    '#859543', '#6d9611', '#7ab303', '#7cca29', '#85be5f', '#77a956', '#638f49', '#58a936',
    '#6e996d', '#54bf5c', '#23be34', '#04a322', '#18d459', '#08b565', '#48a870', '#77ad87',
    '#5ccb89', '#7dc2a7', '#4c9076', '#02985f', '#05c288', '#19cdac', '#20b79b', '#27a28a',
    '#1f9197', '#139cb6', '#0a96d6', '#0eb1f9', '#25c2f5', '#22a6d5', '#12b8d5', '#21c9ca',
    '#64b5b1', '#59a5b7', '#558eb0', '#79bbda', '#75b5fe', '#68a3e1', '#2793ff', '#0f79fd',
    '#0e82e1', '#5b92e7', '#567fca', '#6c7eb1', '#7e90c4', '#90a3d8', '#7399fe', '#6280fb',
    '#5b6cfd', '#756de1', '#8181d6', '#a7aaec', '#9f90e6', '#9f7dfe', '#8d63fa', '#8570c3',
    '#8a75a8', '#9c84c3', '#a074d0', '#ba99e3', '#ca95fe', '#c580fc', '#ba84de', '#c068f9',
    '#aa56e7', '#9d67b2', '#b48fbf', '#caa1d0', '#e376ff', '#c970d4', '#c851d4', '#e263e0',
    '#ea86e7', '#d087cb', '#b95fb1', '#a4749a', '#be77aa', '#d267a9', '#ef73b7', '#e990c3',
    '#fc6ad9', '#e45cbe', '#d341b0', '#e6419a', '#fe55a3', '#e95685', '#e8356d', '#d0528d',
    '#b26387', '#dc7095', '#d68ba1', '#fc7d92', '#c56e7c', '#d3595c', '#eb364a', '#fb5668',
]);

export function nearestModuleColorIndex(color) {
    const [r, g, b] = hexToRgb(color);
    let best = 0;
    let distance = Infinity;
    for (let i = 0; i < MODULE_COLOR_PALETTE.length; i++) {
        const [pr, pg, pb] = hexToRgb(MODULE_COLOR_PALETTE[i]);
        const mean = (r + pr) / 2;
        const dr = r - pr;
        const dg = g - pg;
        const db = b - pb;
        const next = (2 + mean / 256) * dr ** 2 + 4 * dg ** 2 + (2 + (255 - mean) / 256) * db ** 2;
        if (next < distance) { best = i; distance = next; }
    }
    return best;
}
