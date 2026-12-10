import type { ArtPlayerHlsProxySession } from "./art-player-hls-proxy-session";
import { createDevLogger } from "@arm-nator/shared/interfaces";
import { setNativeVideoSource } from "../web-video-support/web-video-native-source.util";
import { getPreparedProxyMimeType } from "../web-video-support/prepared-proxy-source.util";
import type { ArtPlayerEngineHost } from "./art-player-source-config";

const debugSource = createDevLogger("ArtPlayer source teardown");

export interface NativeHlsStart {
  readonly host: ArtPlayerEngineHost;
  readonly proxySession: ArtPlayerHlsProxySession;
  readonly video: HTMLVideoElement;
  readonly url: string;
  readonly resumePlayback: boolean;
  readonly onProxyFailure: () => void;
}

/**
 * Plays HLS with the browser's own support (used only when hls.js cannot run):
 * the video element loads the local relay URL itself.
 */
export function startNativeHls({
  host,
  proxySession,
  video,
  url,
  resumePlayback,
  onProxyFailure,
}: NativeHlsStart): void {
  const { config } = host;
  host.bindControlsSource({ kind: "native" });
  const generation = host.sourceGeneration();
  const isCurrent = () =>
    !host.isDestroyed() && generation === host.sourceGeneration();
  void proxySession
    .load(
      {
        loadSource: (sourceUrl) => {
          const mimeType = getPreparedProxyMimeType(config.preparedProxy);
          if (mimeType) {
            setNativeVideoSource(video, sourceUrl, mimeType);
          } else {
            video.src = sourceUrl;
          }
        },
      },
      url,
      config.hlsRequestHeaders,
      isCurrent,
      config.preparedProxy,
      config.requestPolicy,
      config.direct,
    )
    .then((loaded) => {
      if (!isCurrent()) {
        return;
      }
      if (!loaded) {
        host.clearControlsSource();
        onProxyFailure();
        return;
      }
      video.load();
      if (resumePlayback && host.playbackIntent() !== "pause") {
        void video.play()?.catch(() => undefined);
      }
    })
    .catch((error: unknown) => {
      debugSource("Unable to load the native HLS proxy:", error);
      if (isCurrent()) {
        onProxyFailure();
      }
    });
}
