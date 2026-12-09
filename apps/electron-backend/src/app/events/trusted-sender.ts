import { BrowserWindow } from 'electron';
import App from '../app';

/**
 * True only for IPC sent by the main frame of ARM-Nator's own window. The embedded YouTube and browser
 * views (and any frame inside them) have their own webContents, so they never pass.
 */
export function isMainWindowSender(event: Electron.IpcMainInvokeEvent): boolean {
    const window = BrowserWindow.fromWebContents(event.sender);
    return (
        !!window &&
        window === App.mainWindow &&
        !window.isDestroyed() &&
        window.webContents === event.sender &&
        event.senderFrame === event.sender.mainFrame
    );
}

/** For handlers that choose or launch a program on this Mac. */
export function assertMainWindowSender(event: Electron.IpcMainInvokeEvent, action: string): void {
    if (!isMainWindowSender(event)) {
        throw new Error(`${action} is only allowed from the ARM-Nator window.`);
    }
}
