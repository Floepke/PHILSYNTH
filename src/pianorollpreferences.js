export const SNAP_VELOCITY_ID = 'pianoroll.snapVelocity';
export const SHOW_NOTEHEADS_ID = 'pianoroll.showNoteheads';

export function registerPianorollPreferences(preferencesManager, redraw = () => {}) {
    const settings = { snapVelocity: true, showNoteheads: true };
    preferencesManager.register({
        id: SNAP_VELOCITY_ID, category: 'Pianoroll',
        label: 'Snap velocity values to 16 step grid.',
        description: 'Snap edited velocity values to 1/16 increments. Existing values are not changed.',
        type: 'boolean', defaultValue: true,
        apply: (value) => { settings.snapVelocity = value; redraw(); },
    });
    preferencesManager.register({
        id: SHOW_NOTEHEADS_ID, category: 'Pianoroll',
        label: 'Show Noteheads',
        description: 'Show written and pointer-preview noteheads. Their editing areas remain active when hidden.',
        type: 'boolean', defaultValue: true,
        apply: (value) => { settings.showNoteheads = value; redraw(); },
    });
    return settings;
}
