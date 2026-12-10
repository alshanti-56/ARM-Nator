import type { IncomingMessage } from "node:http";
import { parseByteRange } from "./hls-proxy-helpers";
import type { ProxySession } from "./hls-proxy-types";

/* A response fetched while Auto checked a stream, handed once to the player's first matching request. */

export function takeWarmedResponse(
  session: ProxySession,
  resourceId: string,
  request: IncomingMessage,
): NonNullable<ProxySession["warmedResponse"]> | undefined {
  const warmed = session.warmedResponse;
  if (!warmed || warmed.resourceId !== resourceId) return undefined;
  const resource = session.resources.get(resourceId);
  if (resource?.url !== warmed.sourceUrl || request.method !== warmed.method) return undefined;
  const range = request.headers.range?.trim();
  const exactRequest = !range;
  const compatibleInitialRange =
    session.kind === "progressive-vod" &&
    warmed.response.status === 200 &&
    parseByteRange(range)?.start === 0 &&
    parseByteRange(range)?.end === null;
  if (!exactRequest && !compatibleInitialRange) return undefined;
  session.warmedResponse = undefined;
  clearTimeout(warmed.expiresTimer);
  return warmed;
}

export async function discardWarmedResponse(session: ProxySession): Promise<void> {
  const warmed = session.warmedResponse;
  if (!warmed) {
    await session.warmedResponseCleanup;
    return;
  }
  session.warmedResponse = undefined;
  clearTimeout(warmed.expiresTimer);
  const cleanup = (async () => {
    warmed.controller.abort();
    await warmed.response.body?.cancel().catch(() => undefined);
    session.requests.delete(warmed.controller);
  })();
  session.warmedResponseCleanup = cleanup;
  try {
    await cleanup;
  } finally {
    if (session.warmedResponseCleanup === cleanup) session.warmedResponseCleanup = undefined;
  }
}
