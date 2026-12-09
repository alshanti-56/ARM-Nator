import { Channel } from '@arm-nator/shared/interfaces';
import { initialPlaylistMetaState, PlaylistMetaState } from './playlists.state';

export interface PlaylistState {
    active: Channel | undefined;
    playlists: PlaylistMetaState;
}

export const initialState: PlaylistState = {
    active: undefined,
    playlists: initialPlaylistMetaState,
};
