// Patcher "Snap to Grid": module centers snap to an invisible 10 px grid.
export const GRID = 10;

export const snapToGrid = (v, on = true) => (on ? Math.round(v / GRID) * GRID : Math.round(v));
export const snapModuleAxis = (position, size, on = true) =>
    on ? snapToGrid(position + size / 2) - size / 2 : snapToGrid(position, false);
