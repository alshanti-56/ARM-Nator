import type { PlaybackFailureCategory, PlaybackFailureInput } from './playback-attempt-manager';

function normalizedCode(code: string | undefined): string {
    return (code ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
}

/** Maps known transport and player diagnostics into recovery policy categories. */
export function classifyPlaybackFailure(input: PlaybackFailureInput): PlaybackFailureCategory {
    const status = input.status;
    const code = normalizedCode(input.code);
    if (status === 401 || status === 403) return 'account';
    if (status === 408 || status === 429 || (status !== undefined && status !== null && status >= 500 && status <= 599)) return 'transport';
    if (status === 404 || status === 410) return 'resource';
    if (code === 'provider-rejected') return 'account';
    if (status !== undefined && status !== null && status >= 400 && status <= 499) return 'unknown';
    if (['unsupported-container', 'unsupported-codec', 'media-decode-error', 'decoder-error', 'decode-error'].includes(code)) return 'decoder';
    if (['autoplay-blocked', 'autoplay-error', 'not-allowed', 'user-gesture-required'].includes(code)) return 'autoplay';
    if (['license-error', 'drm-error', 'drm-or-encryption', 'encrypted', 'key-system-error'].includes(code)) return 'drm';
    if (['resource-not-found', 'not-found', 'invalid-resource', 'resource-error', 'unsupported-resource', 'browser-access-error', 'native-unavailable'].includes(code)) return 'resource';
    if (['unauthorized', 'forbidden', 'auth-required', 'account-expired', 'subscription-required'].includes(code)) return 'account';
    if (['network', 'network-error', 'timeout', 'startup-timeout', 'fetch-error', 'connection-error', 'playback-timeout', 'playback-stalled'].includes(code)) return 'transport';
    if (code === 'http-error') return status === undefined || status === null ? 'transport' : 'unknown';
    return 'unknown';
}
