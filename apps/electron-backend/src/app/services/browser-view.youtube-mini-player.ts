import type { ManagedBrowserView } from './browser-view.support';

/**
 * Asks YouTube to switch to its own Miniplayer: clicks its Miniplayer button, or
 * falls back to the player's right-click menu. Sets view.error and calls
 * reportFailure when YouTube offers neither.
 */
export async function toggleYoutubeNativeMiniPlayer(
    view: ManagedBrowserView,
    reportFailure: () => void
): Promise<void> {
    if (view.view.webContents.isDestroyed()) {
        return;
    }

    try {
        const toggled = await view.view.webContents.executeJavaScript(
            `
                (async () => {
                    const isMiniPlayerButton = element => {
                        if (!(element instanceof HTMLElement)) {
                            return false;
                        }
                        if (element.closest('#arm-nator-player-controls')) {
                            return false;
                        }
                        const label = [
                            element.getAttribute('aria-label'),
                            element.getAttribute('title'),
                            element.textContent,
                        ]
                            .filter(Boolean)
                            .join(' ')
                            .toLowerCase();
                        return (
                            element.classList.contains('ytp-miniplayer-button') ||
                            label.includes('miniplayer') ||
                            label.includes('mini player')
                        );
                    };

                    const directButton = Array.from(
                        document.querySelectorAll('button, [role="button"]')
                    ).find(isMiniPlayerButton);
                    if (directButton instanceof HTMLElement) {
                        directButton.click();
                        return true;
                    }

                    const player = document.querySelector('#movie_player');
                    if (!(player instanceof HTMLElement)) {
                        return false;
                    }
                    const playerBounds = player.getBoundingClientRect();
                    return {
                        x: Math.round(playerBounds.left + playerBounds.width / 2),
                        y: Math.round(playerBounds.top + playerBounds.height / 2),
                    };
                })()
            `,
            true
        );

        if (toggled === true) {
            return;
        }
        if (
            !toggled ||
            typeof toggled !== 'object' ||
            typeof toggled.x !== 'number' ||
            typeof toggled.y !== 'number'
        ) {
            if (!toggled) {
                view.error =
                    'YouTube did not expose its Miniplayer control on this page.';
                reportFailure();
            }
            return;
        }

        view.view.webContents.sendInputEvent({
            type: 'mouseDown',
            x: toggled.x,
            y: toggled.y,
            button: 'right',
            clickCount: 1,
        });
        view.view.webContents.sendInputEvent({
            type: 'mouseUp',
            x: toggled.x,
            y: toggled.y,
            button: 'right',
            clickCount: 1,
        });
        await new Promise(resolve => setTimeout(resolve, 180));
        const menuItem = await view.view.webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('[role="menuitem"], .ytp-contextmenu-item')).find(element => element.textContent?.trim().toLowerCase() === 'miniplayer') !== undefined`,
            true
        );
        if (menuItem) {
            await view.view.webContents.executeJavaScript(
                `Array.from(document.querySelectorAll('[role="menuitem"], .ytp-contextmenu-item')).find(element => element.textContent?.trim().toLowerCase() === 'miniplayer')?.click()`,
                true
            );
            return;
        }

        view.error =
            'YouTube did not expose its Miniplayer control on this page.';
        reportFailure();
    } catch (error) {
        view.error = error instanceof Error ? error.message : String(error);
        reportFailure();
    }
}
