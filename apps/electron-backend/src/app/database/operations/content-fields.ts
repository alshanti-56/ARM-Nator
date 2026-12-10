import type { GetColumnData } from 'drizzle-orm';
import * as schema from '@arm-nator/database/schema';

/** The content columns every catalogue read returns, named as the app expects them. */
export function selectContentFields() {
    return {
        id: schema.content.id,
        category_id: schema.content.categoryId,
        title: schema.content.title,
        rating: schema.content.rating,
        genre: schema.content.genre,
        releaseDate: schema.content.releaseDate,
        country: schema.content.country,
        director: schema.content.director,
        cast: schema.content.cast,
        description: schema.content.description,
        metadata_status: schema.content.metadataStatus,
        metadata_attempted_at: schema.content.metadataAttemptedAt,
        metadata_retry_after: schema.content.metadataRetryAfter,
        added: schema.content.added,
        poster_url: schema.content.posterUrl,
        direct_source: schema.content.directSource,
        xtream_id: schema.content.xtreamId,
        type: schema.content.type,
    };
}

export type ContentFields = ReturnType<typeof selectContentFields>;
export type CatalogueContentRow = { [K in keyof ContentFields]: GetColumnData<ContentFields[K]> };
