/**
 * Draws every Material icon name used in the app with the Phosphor icon set.
 *
 * Templates keep writing `<mat-icon>play_arrow</mat-icon>`; this swaps the
 * glyph centrally, including icons whose name changes at runtime. Names not
 * listed here keep their old Material glyph, so nothing ever goes blank.
 * A `:fill` suffix picks Phosphor's filled style (e.g. a saved favourite).
 */
const PHOSPHOR_FOR_MATERIAL: Readonly<Record<string, string>> = {
    account_circle: 'user-circle',
    add: 'plus',
    add_circle: 'plus-circle:fill',
    add_circle_outline: 'plus-circle',
    android: 'android-logo',
    animation: 'sparkle',
    arm_open_slate_reel: 'film-slate',
    arrow_back: 'arrow-left',
    arrow_downward: 'arrow-down',
    arrow_drop_down: 'caret-down:fill',
    arrow_forward: 'arrow-right',
    aspect_ratio: 'frame-corners',
    backup: 'cloud-arrow-up',
    block: 'prohibit',
    bolt: 'lightning',
    brightness_6: 'circle-half',
    cached: 'arrows-clockwise',
    calendar_today: 'calendar-blank',
    cancel: 'x-circle:fill',
    cast: 'screencast',
    category: 'squares-four',
    check: 'check',
    check_box: 'check-square:fill',
    check_box_outline_blank: 'square',
    check_circle: 'check-circle:fill',
    check_circle_outline: 'check-circle',
    chevron_left: 'caret-left',
    chevron_right: 'caret-right',
    clear: 'x',
    close: 'x',
    closed_caption: 'closed-captioning',
    cloud: 'cloud',
    cloud_off: 'cloud-slash',
    code: 'code',
    content_copy: 'copy',
    contrast: 'circle-half',
    cookie: 'cookie',
    crop: 'crop',
    crop_free: 'corners-out',
    dark_mode: 'moon',
    dashboard: 'squares-four',
    delete: 'trash',
    delete_outline: 'trash',
    delete_sweep: 'broom',
    description: 'file-text',
    desktop_windows: 'desktop',
    details: 'info',
    dns: 'hard-drives',
    done: 'check',
    done_all: 'checks',
    download: 'download-simple',
    drag_indicator: 'dots-six-vertical',
    edit: 'pencil-simple',
    equalizer: 'equalizer',
    error: 'warning-circle:fill',
    error_outline: 'warning-circle',
    expand_less: 'caret-up',
    expand_more: 'caret-down',
    explore: 'compass',
    extension: 'puzzle-piece',
    fact_check: 'list-checks',
    favorite: 'heart:fill',
    favorite_border: 'heart',
    filter: 'funnel',
    filter_list: 'funnel-simple',
    folder: 'folder',
    folder_off: 'folder-dashed',
    folder_open: 'folder-open',
    forward: 'arrow-bend-up-right',
    forward_10: 'clock-clockwise',
    fullscreen: 'corners-out',
    fullscreen_exit: 'corners-in',
    graphic_eq: 'waveform',
    grid_view: 'squares-four',
    group: 'users',
    groups: 'users-three',
    handshake: 'handshake',
    hardware: 'cpu',
    hd: 'high-definition',
    height: 'arrows-vertical',
    help: 'question',
    help_outline: 'question',
    history: 'clock-counter-clockwise',
    history_toggle_off: 'clock-counter-clockwise',
    hls: 'broadcast',
    home: 'house',
    hourglass_top: 'hourglass-high',
    http: 'globe-simple',
    https: 'lock-simple',
    image: 'image',
    inbox: 'tray',
    info: 'info',
    info_outline: 'info',
    input: 'sign-in',
    key: 'key',
    keyboard: 'keyboard',
    keyboard_return: 'arrow-elbow-down-left',
    label: 'tag-simple',
    language: 'globe',
    laptop_mac: 'laptop',
    launch: 'arrow-square-out',
    layers: 'stack',
    library_books: 'books',
    light_mode: 'sun',
    link: 'link',
    list: 'list',
    live_tv: 'television',
    lock: 'lock',
    login: 'sign-in',
    loyalty: 'seal-check',
    manage_search: 'magnifying-glass-plus',
    menu: 'list',
    merge: 'git-merge',
    message: 'chat-text',
    monitoring: 'chart-line',
    more_horiz: 'dots-three',
    more_vert: 'dots-three-vertical',
    movie: 'film-strip',
    movie_filter: 'film-slate',
    navigation: 'navigation-arrow',
    network_check: 'wifi-high',
    new_releases: 'sparkle',
    north_east: 'arrow-up-right',
    open_in_full: 'arrows-out',
    open_in_new: 'arrow-square-out',
    password: 'password',
    pause: 'pause:fill',
    pause_circle_outline: 'pause-circle',
    pending: 'dots-three-circle',
    person: 'user',
    person_search: 'user-focus',
    phone: 'phone',
    picture_in_picture_alt: 'picture-in-picture',
    play_arrow: 'play:fill',
    play_circle: 'play-circle:fill',
    play_circle_outline: 'play-circle',
    playlist_add: 'list-plus',
    playlist_add_check: 'list-checks',
    playlist_play: 'playlist',
    preview: 'eye',
    progress_activity: 'spinner-gap',
    public: 'globe',
    public_off: 'globe-x',
    query_stats: 'chart-line-up',
    radio: 'radio',
    radio_button_checked: 'radio-button:fill',
    radio_button_unchecked: 'circle',
    refresh: 'arrow-clockwise',
    remove: 'minus',
    remove_red_eye: 'eye',
    replay: 'arrow-counter-clockwise',
    replay_10: 'clock-counter-clockwise',
    router: 'wifi-high',
    satellite_alt: 'broadcast',
    save: 'floppy-disk',
    schedule: 'clock',
    search: 'magnifying-glass',
    search_off: 'magnifying-glass-minus',
    segment: 'text-align-left',
    settings: 'gear-six',
    signal_wifi_connected_no_internet_4: 'wifi-x',
    skip_next: 'skip-forward:fill',
    skip_previous: 'skip-back:fill',
    smart_display: 'monitor-play',
    sort: 'sort-ascending',
    sort_by_alpha: 'text-aa',
    source: 'code-block',
    space_dashboard: 'house',
    speed: 'gauge',
    star: 'star:fill',
    star_border: 'star',
    start: 'skip-forward',
    stop: 'stop:fill',
    stop_circle: 'stop-circle',
    stream: 'broadcast',
    style: 'palette',
    subdirectory_arrow_right: 'arrow-elbow-down-right',
    subscriptions: 'television-simple',
    subtitles: 'subtitles',
    subtitles_off: 'subtitles-slash',
    swap_horiz: 'arrows-left-right',
    sync: 'arrows-clockwise',
    tab: 'browser',
    tag: 'hash',
    terminal: 'terminal-window',
    text_snippet: 'note',
    theater_comedy: 'mask-happy',
    timeline: 'chart-line',
    timer: 'timer',
    title: 'text-t',
    token: 'coin',
    troubleshoot: 'stethoscope',
    tune: 'sliders-horizontal',
    tv: 'television-simple',
    unfold_more: 'caret-up-down',
    verified: 'seal-check:fill',
    video_library: 'video',
    videocam: 'video-camera',
    view_comfy: 'squares-four',
    view_list: 'list-bullets',
    view_module: 'grid-four',
    view_quilt: 'layout',
    view_sidebar: 'sidebar-simple',
    visibility: 'eye',
    visibility_off: 'eye-slash',
    volume_down: 'speaker-low',
    volume_mute: 'speaker-none',
    volume_off: 'speaker-slash',
    volume_up: 'speaker-high',
    warning: 'warning:fill',
    warning_amber: 'warning',
    web: 'browser',
    web_asset: 'app-window',
};

const SOURCE_CLASS = 'ph-source';

function iconName(icon: HTMLElement): string {
    const holder = icon.querySelector<HTMLElement>(`:scope > .${SOURCE_CLASS}`);
    let text = holder?.textContent ?? '';
    for (const node of Array.from(icon.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
    }
    return text.trim();
}

function clear(icon: HTMLElement): void {
    const previous = icon.dataset['phIcon'];
    if (!previous) return;
    icon.classList.remove('ph', 'ph-fill', 'ph-mapped', `ph-${previous}`);
    delete icon.dataset['phIcon'];
}

function apply(icon: HTMLElement): void {
    if (icon.hasAttribute('svgicon') || icon.hasAttribute('data-mat-icon-type') && icon.getAttribute('data-mat-icon-type') === 'svg') return;
    const target = PHOSPHOR_FOR_MATERIAL[iconName(icon)];
    if (!target) {
        clear(icon);
        return;
    }
    // Keep Angular's text node (it still updates it), just out of sight.
    let holder = icon.querySelector<HTMLElement>(`:scope > .${SOURCE_CLASS}`);
    const strayText = Array.from(icon.childNodes).filter(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim()
    );
    if (strayText.length) {
        if (!holder) {
            holder = document.createElement('span');
            holder.className = SOURCE_CLASS;
            icon.appendChild(holder);
        }
        for (const node of strayText) holder.appendChild(node);
    }
    const [name, weight] = target.split(':');
    if (icon.dataset['phIcon'] === target) return;
    clear(icon);
    icon.classList.add(weight === 'fill' ? 'ph-fill' : 'ph', `ph-${name}`, 'ph-mapped');
    icon.dataset['phIcon'] = target;
}

function iconFor(node: Node | null): HTMLElement | null {
    const element = node instanceof HTMLElement ? node : node?.parentElement ?? null;
    return element?.closest<HTMLElement>('mat-icon') ?? null;
}

export function startPhosphorIcons(root: HTMLElement = document.body): void {
    root.querySelectorAll<HTMLElement>('mat-icon').forEach(apply);
    new MutationObserver((mutations) => {
        const pending = new Set<HTMLElement>();
        for (const mutation of mutations) {
            const owner = iconFor(mutation.target);
            if (owner) pending.add(owner);
            mutation.addedNodes.forEach((node) => {
                if (!(node instanceof HTMLElement)) return;
                if (node.tagName === 'MAT-ICON') pending.add(node);
                node.querySelectorAll<HTMLElement>('mat-icon').forEach((icon) => pending.add(icon));
            });
        }
        pending.forEach(apply);
    }).observe(root, { childList: true, subtree: true, characterData: true });
}
