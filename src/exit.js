import { confirmDialog } from './dialogs.js';

let pending = false;

export async function restartApp(persist, notify) {
    if (pending) return;
    pending = true;
    try {
        const desktop = !!window.modsynthExit;
        const action = desktop ? 'restart the app' : 'reload the page';
        if (!await confirmDialog(`Audio latency has changed. Your project will be autosaved before ${desktop ? 'restarting' : 'reloading'}.`, {
            title: desktop ? 'Restart PHILSYNTH?' : 'Reload PHILSYNTH?', ok: 'Yes', cancel: 'No', focus: 'cancel',
        })) return;
        const saved = await persist.flush();
        if (!saved.local && !saved.disk) {
            notify(`Cannot ${action}: autosave failed. Save your project before continuing.`);
            return;
        }
        if (desktop) await window.modsynthExit.restart();
        else window.location.reload();
    } catch (err) {
        console.error('Could not restart PHILSYNTH:', err);
        notify(`Restart failed: ${err.message}`);
    } finally {
        pending = false;
    }
}

// ask: the Exit menu item and Escape confirm first (a stray Escape must not quit); closing the
// window or Cmd/Ctrl+Q already is the choice to quit (ask: false). Both autosave first.
export async function exitToOS(persist, notify, { ask = true } = {}) {
    if (pending) return;
    pending = true;
    try {
        if (ask && !await askExit()) return;
        const saved = await persist.flush();
        if (!saved.local && !saved.disk) {
            notify('Exit cancelled: autosave failed. Use Save in the main menu (top-right logo) to keep your project before closing.');
            return;
        }
        if (window.modsynthExit) {
            window.modsynthExit.confirm();
            return;
        }
        // Browsers may refuse to close a manually opened tab.
        window.close();
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (!window.closed) notify('Your browser did not close this tab. Close the tab or window manually to exit.');
    } catch (err) {
        console.error('Could not exit PHILSYNTH:', err);
        notify(`Exit failed: ${err.message}`);
    } finally {
        pending = false;
    }
}

async function askExit() {
    const dialog = document.getElementById('confirm-dialog');
    const keys = (e) => {
        if (!['Escape', 'Enter'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) dialog.close(e.key === 'Enter' ? 'ok' : 'cancel');
    };
    dialog.addEventListener('keydown', keys);
    try {
        return await confirmDialog('Your project will be autosaved before closing.', {
            title: 'Exit to OS?', ok: 'Yes', cancel: 'No',
        });
    } finally {
        dialog.removeEventListener('keydown', keys);
    }
}
