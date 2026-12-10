import assert from 'node:assert/strict';
import { test } from 'node:test';
import '@angular/compiler';
import Hls, { ErrorDetails, ErrorTypes, type ErrorData } from 'hls.js';
import type { WebVideoControlsAdapter } from '../player-controls';
import type { PlaybackDiagnostic } from '../playback-diagnostics/playback-diagnostics.util';

class Video extends EventTarget {
    currentTime = 0;
    paused = false;
    ended = false;
    error = null;
    buffered = { length: 0, start: () => 0, end: () => 0 };
    play() {
        return Promise.resolve();
    }
}

test('ArtPlayer repairs a dropped live HLS connection quietly and reports it only when the repair gives up', async (context) => {
    context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
    Object.defineProperty(globalThis, 'self', { configurable: true, value: globalThis });
    const { ArtPlayerSourceSession } = await import('./art-player-source-session');
    const supported = Hls.isSupported;
    const attach = Hls.prototype.attachMedia;
    const load = Hls.prototype.loadSource;
    const start = Hls.prototype.startLoad;
    const stop = Hls.prototype.stopLoad;
    const destroy = Hls.prototype.destroy;
    const instances: Hls[] = [];
    // The browser transport and MSE attachment are external boundaries; the
    // real error handling and recovery scheduler run.
    Hls.isSupported = () => true;
    Hls.prototype.attachMedia = function () {
        instances.push(this);
    };
    Hls.prototype.loadSource = () => undefined;
    Hls.prototype.startLoad = () => undefined;
    Hls.prototype.stopLoad = () => undefined;
    Hls.prototype.destroy = () => undefined;
    Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
            electron: {
                createHlsProxySession: async () => ({ id: 'local', url: 'http://127.0.0.1/manifest.m3u8' }),
                releaseHlsProxySession: async () => undefined,
            },
        },
    });
    const issues: PlaybackDiagnostic[] = [];
    const repairStates: boolean[] = [];
    const session = new ArtPlayerSourceSession({
        controlsAdapter: {
            registerPlaybackIntentListener: () => () => undefined,
        } as unknown as WebVideoControlsAdapter,
        isLive: () => true,
        showCaptions: () => false,
        emitPlaybackIssue: (issue) => issues.push(issue),
        onSelfRepairChange: (active) => repairStates.push(active),
    });
    const video = new Video() as unknown as HTMLVideoElement;
    const dropConnection = () =>
        instances.at(-1)?.trigger(Hls.Events.ERROR, {
            fatal: true,
            type: ErrorTypes.NETWORK_ERROR,
            details: ErrorDetails.LEVEL_LOAD_ERROR,
            error: new Error('playlist request returned 503'),
            response: { code: 503, text: 'Service Unavailable', url: 'https://provider.test/live.m3u8' },
        } as ErrorData);
    try {
        session.customType.m3u8(video, 'https://provider.test/live.m3u8', {} as never);
        await new Promise<void>((resolve) => setImmediate(resolve));
        dropConnection();
        assert.deepEqual(repairStates, [true], 'the app is told that ArtPlayer is repairing');

        // Each reconnect fails again until ArtPlayer's 10 second budget runs out.
        for (let elapsed = 0; elapsed < 9_000; elapsed += 250) {
            context.mock.timers.tick(250);
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (instances.length > 1) dropConnection();
        }
        assert.equal(issues.length, 0, 'no problem is reported while the repair is still running');

        for (let elapsed = 0; elapsed < 10_000 && issues.length === 0; elapsed += 250) {
            context.mock.timers.tick(250);
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (issues.length === 0) dropConnection();
        }
        assert.equal(issues.length, 1, 'the problem is reported once the repair gives up');
        assert.equal(repairStates.at(-1), false, 'the app is told the repair has ended');
    } finally {
        session.destroy();
        Hls.isSupported = supported;
        Hls.prototype.attachMedia = attach;
        Hls.prototype.loadSource = load;
        Hls.prototype.startLoad = start;
        Hls.prototype.stopLoad = stop;
        Hls.prototype.destroy = destroy;
        if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
        else Reflect.deleteProperty(globalThis, 'window');
        if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
        else Reflect.deleteProperty(globalThis, 'self');
    }
});
