import { Channel, VideoPlayer } from '@arm-nator/shared/interfaces';
import { isDashChannel } from '@arm-nator/providers/shared/util';

/**
 * Decides whether activating a channel should auto-launch the configured
 * external player. DASH (`.mpd`) channels use the inline Shaka engine because
 * MPV/VLC cannot receive their DRM configuration.
 */
export function shouldAutoLaunchExternalPlayer(
    settings:
        | { player?: VideoPlayer; openStreamOnDoubleClick?: boolean }
        | null
        | undefined,
    startPlayback: boolean | undefined,
    channel: Channel,
    player: VideoPlayer.MPV | VideoPlayer.VLC
): boolean {
    if (!settings || Object.keys(settings).length === 0) {
        return false;
    }

    const startRequested =
        !settings.openStreamOnDoubleClick || startPlayback === true;
    return (
        startRequested &&
        settings.player === player &&
        channel.radio !== 'true' &&
        !isDashChannel(channel)
    );
}
