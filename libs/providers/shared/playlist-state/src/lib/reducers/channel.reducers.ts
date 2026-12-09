import { on } from '@ngrx/store';
import { ChannelActions } from '../actions';
import { PlaylistState } from '../state';

export const channelReducers = [
    on(
        ChannelActions.setActiveChannelSuccess,
        (state, action): PlaylistState => {
            return {
                ...state,
                active: action.channel,
            };
        }
    ),
    on(ChannelActions.resetActiveChannel, (state): PlaylistState => {
        return {
            ...state,
            active: undefined,
        };
    }),
];
