import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { destroyReadableAndWait } from "./hls-proxy-helpers";

/**
 * Pipes a provider response body to the player. Resolves when the player has
 * the whole body or closed the connection; rejects if the provider body fails
 * or ends early, so a cut-off stream is never mistaken for a complete one.
 */
export function pipeUpstreamBody(
  upstreamBody: ReadableStream<Uint8Array>,
  response: ServerResponse,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const body = Readable.fromWeb(upstreamBody as never);
    let settled = false;
    let terminating = false;
    const cleanup = () => {
      body.off("error", fail);
      body.off("close", bodyClose);
      response.off("error", fail);
      response.off("close", responseClose);
      response.off("finish", finish);
    };
    const complete = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const fail = (error: Error) => {
      if (settled || terminating) return;
      terminating = true;
      body.unpipe(response);
      void destroyReadableAndWait(body).then((destroyError) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error ?? destroyError);
      });
    };
    const responseClose = () => {
      if (settled || terminating) return;
      terminating = true;
      body.unpipe(response);
      void destroyReadableAndWait(body).then((destroyError) => {
        if (settled) return;
        if (destroyError) {
          settled = true;
          cleanup();
          reject(destroyError);
        } else {
          complete();
        }
      });
    };
    const bodyClose = () => {
      if (!body.readableEnded && !response.destroyed && !response.writableFinished) {
        fail(new Error("Playback response body closed before reaching EOF."));
      }
    };
    const finish = () => {
      if (!terminating) complete();
    };
    body.once("error", fail);
    body.once("close", bodyClose);
    response.once("error", fail);
    response.once("close", responseClose);
    response.once("finish", finish);
    if (response.destroyed) {
      responseClose();
      return;
    }
    if (response.writableFinished) {
      complete();
      return;
    }
    body.pipe(response);
  });
}
