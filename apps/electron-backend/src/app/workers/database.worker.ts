import {
  closeWorkerDatabase,
  getWorkerDatabase,
} from './database.worker-connection';
import {
  parentPort,
} from 'worker_threads';
import {
  SearchQueryCache,
  isSearchCatalogueMutation,
} from './search-query-cache';
import type {
  XtreamCatalogueSnapshot,
  XtreamCatalogueAccountIdentity,
  XtreamBackupFavoriteItem,
  XtreamBackupRecentlyViewedItem,
} from '@arm-nator/shared/interfaces';
import type {
  DbOperationEvent,
  DbWorkerIncomingMessage,
  DbWorkerMessage,
  DbWorkerRequestMessage,
} from './database-worker.types';
import {
  DB_OPERATION_NAMES,
  DB_OPERATION_PHASES,
} from './database-worker.types';
import {
  replaceXtreamCatalogue,
  globalSearch,
  saveContent,
} from '../database/operations/content.operations';
import {
  deleteAllPlaylists,
  deletePlaylist,
  getAppPlaylist,
  type AppPlaylistGetPhaseCapture,
  type AppPlaylistUpsertPhaseCapture,
  upsertAppPlaylist,
} from '../database/operations/playlist.operations';
import {
  deleteXtreamContent,
  restoreXtreamUserData,
} from '../database/operations/xtream.operations';
import {
  armWorkerPerformanceCapture,
  executeWithWorkerPerformanceCapture,
  registerDatabaseWorkerPerformanceCapture,
  releaseDatabaseWorkerPerformanceCapture,
  stampWorkerPerformanceResponsePostedEpoch,
  startWorkerPerformanceCapture,
  type WorkerPerformanceCapture,
} from './worker-performance-capture';
import {
  captureWorkerPerformancePhase,
  captureWorkerPerformancePhaseAsync,
} from './worker-performance-phase';
import {
  handleDatabaseWorkerPostGcHeapRequest,
  isDatabaseWorkerPostGcHeapRequest,
} from './database-worker-post-gc-heap';
import {
  handleCatalogRequest,
} from './database-worker-catalog-requests';
import {
  handlePlaylistRequest,
} from './database-worker-playlist-requests';
import {
  handleUserDataRequest,
} from './database-worker-user-data-requests';
import {
  UNHANDLED_DB_REQUEST,
} from './database-worker-unhandled';

const loggerLabel = '[DB Worker]';
const batchDelayMs = Number.parseInt(
    process.env['ARM_NATOR_DB_WORKER_BATCH_DELAY_MS'] ?? '0',
    10
);

type ActiveOperationState = {
    cancelled: boolean;
};

type PreRegisteredActiveOperation = {
    operationId: string;
    state: ActiveOperationState;
};

type OperationController = {
    control: {
        checkpoint: () => Promise<void>;
        onProgress: (progress: {
            phase: string;
            current?: number;
            total?: number;
            increment?: number;
        }) => Promise<void>;
    };
    emitStarted: (event: Partial<DbOperationEvent> & { phase: string }) => void;
    emitCompleted: (
        event?: Partial<DbOperationEvent> & { phase?: string }
    ) => void;
    emitCancelled: (
        event?: Partial<DbOperationEvent> & { phase?: string }
    ) => void;
    emitError: (
        error: unknown,
        event?: Partial<DbOperationEvent> & { phase?: string }
    ) => void;
    cleanup: () => void;
};

const activeOperations = new Map<string, ActiveOperationState>();
const searchPages = new SearchQueryCache<Awaited<ReturnType<typeof globalSearch>>[number]>();
const activePerformanceCaptures = new Set<WorkerPerformanceCapture>();

if (!parentPort) {
    throw new Error('Database worker must be started with a parent port');
}

function createAbortError(message: string): Error {
    const error = new Error(message);
    error.name = 'AbortError';
    return error;
}

function isAbortError(error: unknown): boolean {
    return error instanceof Error && error.name === 'AbortError';
}

function serializeError(error: unknown) {
    if (error instanceof Error) {
        return {
            name: error.name,
            message: error.message,
            stack: error.stack,
        };
    }

    return {
        message: String(error),
    };
}

function postMessage(message: DbWorkerMessage): void {
    parentPort?.postMessage(message);
}

function postEvent(requestId: string, event: DbOperationEvent): void {
    postMessage({
        type: 'event',
        requestId,
        event,
    });
}

async function pauseBetweenBatches(): Promise<void> {
    if (batchDelayMs <= 0) {
        return;
    }

    await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
}

function createOperationController(
    config: {
        operationId?: string;
        operation: string;
        playlistId?: string;
        requestId: string;
        cancellable?: boolean;
    },
    preRegisteredState?: ActiveOperationState
): OperationController {
    const { operationId, operation, playlistId, requestId } = config;
    const cancellable = config.cancellable ?? true;
    const activeState =
        operationId && cancellable
            ? (preRegisteredState ?? { cancelled: false })
            : null;

    if (operationId && activeState) {
        activeOperations.set(operationId, activeState);
    }

    let lastEvent: Partial<DbOperationEvent> = {};

    const send = (
        status: DbOperationEvent['status'],
        event: Partial<DbOperationEvent> = {}
    ): void => {
        const mergedEvent: DbOperationEvent = {
            operationId,
            operation,
            playlistId,
            status,
            phase: event.phase ?? lastEvent.phase,
            current: event.current ?? lastEvent.current,
            total: event.total ?? lastEvent.total,
            increment: event.increment,
            error: event.error,
        };

        lastEvent = {
            phase: mergedEvent.phase,
            current: mergedEvent.current,
            total: mergedEvent.total,
        };
        postEvent(requestId, mergedEvent);
    };

    const checkpoint = async (): Promise<void> => {
        if (activeState?.cancelled) {
            throw createAbortError(`Operation "${operation}" was cancelled`);
        }

        await pauseBetweenBatches();

        if (activeState?.cancelled) {
            throw createAbortError(`Operation "${operation}" was cancelled`);
        }
    };

    return {
        control: {
            checkpoint,
            onProgress: async (progress) => {
                send('progress', progress);
            },
        },
        emitStarted: (event) => {
            send('started', event);
        },
        emitCompleted: (event) => {
            send('completed', event);
        },
        emitCancelled: (event) => {
            send('cancelled', event);
        },
        emitError: (error, event) => {
            send('error', {
                ...event,
                error: error instanceof Error ? error.message : String(error),
            });
        },
        cleanup: () => {
            if (
                operationId &&
                activeOperations.get(operationId) === activeState
            ) {
                activeOperations.delete(operationId);
            }
        },
    };
}

async function executeTrackedOperation<TResult>(
    config: Parameters<typeof createOperationController>[0],
    handler: (controller: OperationController) => Promise<TResult>,
    preRegisteredState?: ActiveOperationState
): Promise<TResult> {
    const controller = createOperationController(config, preRegisteredState);

    try {
        return await handler(controller);
    } catch (error) {
        if (isAbortError(error)) {
            controller.emitCancelled();
        } else {
            controller.emitError(error);
        }
        throw error;
    } finally {
        controller.cleanup();
    }
}

function preRegisterCancellableOperation(
    message: DbWorkerRequestMessage
): PreRegisteredActiveOperation | null {
    switch (message.operation) {

        case 'DB_SAVE_CONTENT':
        case 'DB_REPLACE_XTREAM_CATALOGUE':
        case 'DB_DELETE_PLAYLIST':
        case 'DB_DELETE_XTREAM_CONTENT':
        case 'DB_RESTORE_XTREAM_USER_DATA':
            break;
        default:
            return null;
    }

    if (
        typeof message.payload !== 'object' ||
        message.payload === null ||
        Array.isArray(message.payload)
    ) {
        return null;
    }
    const operationId = (message.payload as Record<string, unknown>)[
        'operationId'
    ];
    if (typeof operationId !== 'string' || operationId.length === 0) {
        return null;
    }

    const state: ActiveOperationState = { cancelled: false };
    activeOperations.set(operationId, state);
    return { operationId, state };
}

function releasePreRegisteredOperation(
    operation: PreRegisteredActiveOperation | null
): void {
    if (
        operation &&
        activeOperations.get(operation.operationId) === operation.state
    ) {
        activeOperations.delete(operation.operationId);
    }
}

async function executeRequest(
    message: DbWorkerRequestMessage,
    preRegisteredState?: ActiveOperationState,
    performanceCapture: WorkerPerformanceCapture | null = null
) {
    const db = await getWorkerDatabase();

    for (const handle of [
        handleCatalogRequest,
        handlePlaylistRequest,
        handleUserDataRequest,
    ]) {
        const result = await handle(db, message);
        if (result !== UNHANDLED_DB_REQUEST) return result;
    }

    switch (message.operation) {
        case 'DB_SAVE_CONTENT': {
            const payload = message.payload as {
                playlistId: string;
                streams: Array<Record<string, unknown>>;
                type: 'live' | 'movie' | 'series';
                operationId?: string;
            };

            return executeTrackedOperation(
                {
                    requestId: message.requestId,
                    operation: DB_OPERATION_NAMES.SAVE_CONTENT,
                    operationId: payload.operationId,
                    playlistId: payload.playlistId,
                },
                async (controller) => {
                    controller.emitStarted({
                        phase: DB_OPERATION_PHASES.PREPARING_CONTENT,
                        current: 0,
                        total: payload.streams.length,
                    });

                    const result = await saveContent(
                        db,
                        payload.playlistId,
                        payload.streams,
                        payload.type,
                        controller.control
                    );

                    controller.emitCompleted({
                        phase: DB_OPERATION_PHASES.SAVING_CONTENT,
                        current: result.count,
                        total: result.count,
                    });

                    return result;
                },
                preRegisteredState
            );
        }

        case 'DB_REPLACE_XTREAM_CATALOGUE': {
            const payload = message.payload as { playlistId: string; snapshot: XtreamCatalogueSnapshot; account: XtreamCatalogueAccountIdentity; operationId?: string };
            return executeTrackedOperation({ requestId: message.requestId, operation: DB_OPERATION_NAMES.REFRESH_CATALOGUE, operationId: payload.operationId, playlistId: payload.playlistId }, async controller => {
                controller.emitStarted({ phase: 'staging-catalogue' });
                const result = await replaceXtreamCatalogue(db, payload.playlistId, payload.snapshot, controller.control, payload.account);
                controller.emitCompleted({ phase: 'catalogue-ready', current: result.count, total: result.count });
                return result;
            }, preRegisteredState);
        }

        case 'DB_GLOBAL_SEARCH': {
            const payload = message.payload as {
                searchTerm: string;
                types: string[];
                excludeHidden?: boolean;
                sources?: Array<'xtream'>;
                options?: {
                    limit?: number;
                    offset?: number;
                };
            };
            return searchPages.read(JSON.stringify(payload), () => globalSearch(
                db,
                payload.searchTerm,
                payload.types,
                payload.excludeHidden,
                payload.sources,
                payload.options
            ));
        }

        case 'DB_UPSERT_APP_PLAYLIST': {
            const capturePhase: AppPlaylistUpsertPhaseCapture | undefined =
                performanceCapture
                    ? {
                          captureAsync: (phase, execute, metadata) =>
                              captureWorkerPerformancePhaseAsync(
                                  performanceCapture,
                                  phase,
                                  execute,
                                  metadata
                              ),
                          captureSync: (phase, execute, metadata) =>
                              captureWorkerPerformancePhase(
                                  performanceCapture,
                                  phase,
                                  execute,
                                  metadata
                              ),
                      }
                    : undefined;
            return upsertAppPlaylist(
                db,
                message.payload as Record<string, unknown>,
                capturePhase
            );
        }

        case 'DB_GET_APP_PLAYLIST': {
            const payload = message.payload as { playlistId: string };
            const capturePhase: AppPlaylistGetPhaseCapture | undefined =
                performanceCapture
                    ? {
                          captureAsync: (phase, execute, metadata) =>
                              captureWorkerPerformancePhaseAsync(
                                  performanceCapture,
                                  phase,
                                  execute,
                                  metadata
                              ),
                          captureSync: (phase, execute, metadata) =>
                              captureWorkerPerformancePhase(
                                  performanceCapture,
                                  phase,
                                  execute,
                                  metadata
                              ),
                      }
                    : undefined;
            return getAppPlaylist(db, payload.playlistId, capturePhase);
        }

        case 'DB_DELETE_PLAYLIST': {
            const payload = message.payload as {
                playlistId: string;
                operationId?: string;
            };

            return executeTrackedOperation(
                {
                    requestId: message.requestId,
                    operation: DB_OPERATION_NAMES.DELETE_PLAYLIST,
                    operationId: payload.operationId,
                    playlistId: payload.playlistId,
                },
                async (controller) => {
                    controller.emitStarted({
                        phase: DB_OPERATION_PHASES.DELETING_FAVORITES,
                        current: 0,
                    });

                    const result = await deletePlaylist(
                        db,
                        payload.playlistId,
                        controller.control
                    );

                    controller.emitCompleted({
                        phase: DB_OPERATION_PHASES.DELETING_PLAYLIST,
                        current: 1,
                        total: 1,
                    });

                    return result;
                },
                preRegisteredState
            );
        }

        case 'DB_DELETE_ALL_PLAYLISTS': {
            const payload = message.payload as { operationId?: string };

            return executeTrackedOperation(
                {
                    requestId: message.requestId,
                    operation: DB_OPERATION_NAMES.DELETE_ALL_PLAYLISTS,
                    operationId: payload.operationId,
                    cancellable: false,
                },
                async (controller) => {
                    controller.emitStarted({
                        phase: DB_OPERATION_PHASES.DELETING_FAVORITES,
                        current: 0,
                        total: 7,
                    });

                    const result = await deleteAllPlaylists(
                        db,
                        controller.control
                    );

                    controller.emitCompleted({
                        phase: DB_OPERATION_PHASES.DELETING_PLAYLISTS,
                        current: 7,
                        total: 7,
                    });

                    return result;
                }
            );
        }

        case 'DB_DELETE_XTREAM_CONTENT': {
            const payload = message.payload as {
                playlistId: string;
                operationId?: string;
            };

            return executeTrackedOperation(
                {
                    requestId: message.requestId,
                    operation: DB_OPERATION_NAMES.DELETE_XTREAM_CONTENT,
                    operationId: payload.operationId,
                    playlistId: payload.playlistId,
                },
                async (controller) => {
                    controller.emitStarted({
                        phase: DB_OPERATION_PHASES.COLLECTING_USER_DATA,
                        current: 0,
                    });

                    const result = await deleteXtreamContent(
                        db,
                        payload.playlistId,
                        controller.control
                    );

                    controller.emitCompleted({
                        phase: DB_OPERATION_PHASES.DELETING_CATEGORIES,
                    });

                    return result;
                },
                preRegisteredState
            );
        }

        case 'DB_RESTORE_XTREAM_USER_DATA': {
            const payload = message.payload as {
                playlistId: string;
                favorites: XtreamBackupFavoriteItem[];
                recentlyViewed: XtreamBackupRecentlyViewedItem[];
                operationId?: string;
            };

            return executeTrackedOperation(
                {
                    requestId: message.requestId,
                    operation: DB_OPERATION_NAMES.RESTORE_XTREAM_USER_DATA,
                    operationId: payload.operationId,
                    playlistId: payload.playlistId,
                },
                async (controller) => {
                    const totalItems =
                        payload.favorites.length +
                        payload.recentlyViewed.length;
                    controller.emitStarted({
                        phase: DB_OPERATION_PHASES.RESTORING_FAVORITES,
                        current: 0,
                        total: totalItems,
                    });

                    const result = await restoreXtreamUserData(
                        db,
                        payload.playlistId,
                        payload.favorites,
                        payload.recentlyViewed,
                        controller.control
                    );

                    controller.emitCompleted({
                        phase: DB_OPERATION_PHASES.RESTORING_RECENTLY_VIEWED,
                        current: totalItems,
                        total: totalItems,
                    });

                    return result;
                },
                preRegisteredState
            );
        }
    }
}

parentPort.on('message', async (message: DbWorkerIncomingMessage) => {
    if (isDatabaseWorkerPostGcHeapRequest(message)) {
        handleDatabaseWorkerPostGcHeapRequest(
            message,
            activePerformanceCaptures.size === 0
        );
        return;
    }

    if (message.type === 'cancel') {
        const activeOperation = activeOperations.get(message.operationId);
        if (activeOperation) {
            activeOperation.cancelled = true;
        }
        return;
    }

    const preRegisteredOperation = preRegisterCancellableOperation(message);
    const localWorkStartedAt = Date.now();
    const invalidatesSearch = isSearchCatalogueMutation(message.operation);
    if (invalidatesSearch) searchPages.clear();
    let performanceCapture: WorkerPerformanceCapture | null = null;
    const execution = await (async () => {
        try {
            performanceCapture = startWorkerPerformanceCapture({
                requestId: message.requestId,
            });
            registerDatabaseWorkerPerformanceCapture(
                activePerformanceCaptures,
                performanceCapture
            );
            await armWorkerPerformanceCapture(performanceCapture);
            return await executeWithWorkerPerformanceCapture(
                performanceCapture,
                () =>
                    executeRequest(
                        message,
                        preRegisteredOperation?.state,
                        performanceCapture
                    )
            );
        } finally {
            // A refresh can yield between batches. Discard queries started against
            // its old catalogue before the transaction committed (or failed).
            if (invalidatesSearch) searchPages.clear();
            releaseDatabaseWorkerPerformanceCapture(
                activePerformanceCaptures,
                performanceCapture
            );
            releasePreRegisteredOperation(preRegisteredOperation);
        }
    })();

    if (execution.success) {
        postMessage({
            type: 'response',
            requestId: message.requestId,
            success: true,
            result: execution.result,
            localWorkDurationMs: process.env['ARM_NATOR_PERF_CAPTURE'] === '1' ? Date.now() - localWorkStartedAt : undefined,
            performance: stampWorkerPerformanceResponsePostedEpoch(
                performanceCapture,
                execution.performance
            ),
        });
    } else {
        console.error(
            loggerLabel,
            `Error handling ${message.operation}:`,
            execution.error
        );
        postMessage({
            type: 'response',
            requestId: message.requestId,
            success: false,
            error: serializeError(execution.error),
            performance: stampWorkerPerformanceResponsePostedEpoch(
                performanceCapture,
                execution.performance
            ),
        });
    }
});

process.on('exit', () => {
    closeWorkerDatabase();
});

postMessage({ type: 'ready' });
