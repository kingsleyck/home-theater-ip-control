(() => {
  const standalone = window.navigator.standalone === true
    || (typeof window.matchMedia === "function" && (
      window.matchMedia("(display-mode: standalone)").matches
      || window.matchMedia("(display-mode: fullscreen)").matches
      || window.matchMedia("(display-mode: minimal-ui)").matches
    ));
  document.documentElement.classList.toggle("standalone", standalone);
  if (standalone) {
    document.documentElement.style.setProperty("--app-height", "100vh");
  }

  const CFG = window.THEATER_CONFIG;
  const STORAGE_URL = "theater.haUrl";
  const STORAGE_TOKEN = "theater.haToken";
  const STORAGE_THEME = "theater.theme";
  const STORAGE_DEFAULT_VOLUME = "theater.defaultVolume";
  const STORAGE_XBOX_FAVORITES = "theater.xboxFavoriteApps";
  const STORAGE_XBOX_BLACKLIST = "theater.xboxAppBlacklist";
  const STORAGE_XBOX_CATALOG = "theater.xboxAppCatalog";
  const STORAGE_ATV_FAVORITES = "theater.appletvFavoriteApps";
  const STORAGE_ATV_BLACKLIST = "theater.appletvAppBlacklist";
  const STORAGE_ATV_CATALOG = "theater.appletvAppCatalog";
  const DEFAULT_XBOX_BLACKLIST = [
    { productId: "9NBLGGGZ5QDQ", label: "Xbox Original Avatars" },
    { productId: "9PJJ1K9DZMRS", label: "HBO Max" },
    { productId: "9N0866FS04W8", label: "Dolby Access" },
  ];
  const DEFAULT_ATV_BLACKLIST = [
    { bundleId: "com.apple.TVSettings", label: "Settings" },
    { bundleId: "com.apple.TVAppStore", label: "App Store" },
    { bundleId: "com.apple.TVSearch", label: "Search" },
  ];
  const THEME_IDS = ["ember", "void", "phosphor", "abyss"];
  const RECONNECT_UI_AFTER = 3;
  const ACTIVITIES = (CFG && Array.isArray(CFG.activities)) ? CFG.activities : [];
  const ACTIVITY_BY_ID = Object.fromEntries(ACTIVITIES.map((a) => [a.id, a]));
  const ACTIVITY_BY_LABEL = Object.fromEntries(ACTIVITIES.map((a) => [a.label, a]));
  const SCRIPT_KEYS = ACTIVITIES.map((a) => a.id).concat(["shutdown", "resync"]);
  const ACTIVITY_LABEL = Object.assign(
    { shutdown: "Shutdown", resync: "Resync" },
    Object.fromEntries(ACTIVITIES.map((a) => [a.id, a.label])),
  );

  const $ = (id) => document.getElementById(id);
  const setupEl = $("setup");
  const mainEl = $("main");
  const banner = $("banner");
  const progressEl = $("progress");
  const progressTitle = $("progress-title");
  const progressDetail = $("progress-detail");
  const statusEl = $("status");
  const activityTitle = $("activity-title");
  const activitiesEl = $("activities");
  const reconnectBtn = $("reconnect");
  const helpBtn = $("help");
  const hasLumagenHelp = !!(CFG && CFG.roles && CFG.roles.lumagenRestart);
  if (helpBtn) helpBtn.hidden = !hasLumagenHelp;
  const settingsSheet = $("settings-sheet");
  const openSettingsBtn = $("open-settings");
  const idleOpenSettingsBtn = $("idle-open-settings");
  const settingsBackBtn = $("settings-back");
  const volume = $("volume");
  const volumeLabel = $("volume-label");
  const muteBtn = $("mute");
  const volUp = $("vol-up");
  const volDown = $("vol-down");
  const discState = $("disc-state");
  const xboxState = $("xbox-state");
  const appletvState = $("appletv-state");
  const idleDeck = $("idle-deck");
  const deviceSheet = $("device-sheet");
  const deviceBody = $("device-body");
  const deviceTitle = $("device-title");
  const deviceKicker = $("device-kicker");
  const deviceLive = $("device-live");
  const deviceBack = $("device-back");
  applyRoomName();
  applyShutdownCopy();

  function applyCacheFootnote() {
    const note = $("settings-cache");
    if (!note) return;
    const script = document.querySelector('script[src*="app.js"]');
    const src = script ? script.getAttribute("src") : "";
    const match = /[?&]v=(\d+)/.exec(src);
    note.textContent = match ? "v" + match[1] : "";
  }
  applyCacheFootnote();

  const entityIds = CFG
    ? [
        ...Object.values(CFG.scripts || {}),
        CFG.helpers.activity,
        CFG.helpers.error,
        ...Object.values(CFG.roles),
      ]
    : [];

  let haUrl = "";
  let token = "";
  let ws = null;
  let wantLive = false;
  let reconnectTimer = 0;
  let reconnectAttempt = 0;
  let msgId = 1;
  const pending = new Map();
  let states = {};
  let volumeBusy = false;
  let defaultVolumeArmed = false;
  let startKey = null;
  let startAt = 0;
  let helpUntil = 0;
  let CONTRACTS = {};
  let settleUntil = 0;
  let settleNote = "";
  let sheetDevice = null;
  let sheetSig = "";
  let noticeText = "";
  let noticeUntil = 0;
  let authRejected = false;
  let statusHtml = "";

  const host = {};
  function bindHost(name, read, write) {
    const desc = { enumerable: true, configurable: true, get: read };
    if (write) desc.set = write;
    Object.defineProperty(host, name, desc);
  }
  bindHost("haUrl", () => haUrl, (value) => { haUrl = value; });
  bindHost("token", () => token, (value) => { token = value; });
  bindHost("ws", () => ws, (value) => { ws = value; });
  bindHost("wantLive", () => wantLive, (value) => { wantLive = value; });
  bindHost("reconnectTimer", () => reconnectTimer, (value) => { reconnectTimer = value; });
  bindHost("reconnectAttempt", () => reconnectAttempt, (value) => { reconnectAttempt = value; });
  bindHost("msgId", () => msgId, (value) => { msgId = value; });
  bindHost("states", () => states, (value) => { states = value; });
  bindHost("volumeBusy", () => volumeBusy, (value) => { volumeBusy = value; });
  bindHost("defaultVolumeArmed", () => defaultVolumeArmed, (value) => { defaultVolumeArmed = value; });
  bindHost("startKey", () => startKey, (value) => { startKey = value; });
  bindHost("startAt", () => startAt, (value) => { startAt = value; });
  bindHost("helpUntil", () => helpUntil, (value) => { helpUntil = value; });
  bindHost("CONTRACTS", () => CONTRACTS, (value) => { CONTRACTS = value; });
  bindHost("settleUntil", () => settleUntil, (value) => { settleUntil = value; });
  bindHost("settleNote", () => settleNote, (value) => { settleNote = value; });
  bindHost("sheetDevice", () => sheetDevice, (value) => { sheetDevice = value; });
  bindHost("sheetSig", () => sheetSig, (value) => { sheetSig = value; });
  bindHost("noticeText", () => noticeText, (value) => { noticeText = value; });
  bindHost("noticeUntil", () => noticeUntil, (value) => { noticeUntil = value; });
  bindHost("authRejected", () => authRejected, (value) => { authRejected = value; });
  const NOTICE_MS = 8000;

  function showNotice(text) {
    noticeText = text;
    noticeUntil = Date.now() + NOTICE_MS;
    render();
  }

  function activeNotice() {
    if (!noticeText) return "";
    if (Date.now() >= noticeUntil) {
      noticeText = "";
      noticeUntil = 0;
      return "";
    }
    return noticeText;
  }

  function isOn(state) {
    if (!state) return false;
    const s = String(state).toLowerCase();
    return !["off", "unavailable", "unknown", "standby"].includes(s);
  }

  function isAvrOn(avrOrState) {
    const state = avrOrState && typeof avrOrState === "object" ? avrOrState.state : avrOrState;
    const name = String(state || "").toLowerCase();
    return name === "on" || name === "playing" || name === "paused" || name === "idle";
  }

  const XBOX_TEXT_RESERVED = new Set([
    "A", "B", "X", "Y", "Up", "Down", "Left", "Right", "Menu", "View", "Nexus",
    "WakeUp", "TurnOff", "Reboot", "Mute", "Unmute", "Play", "Pause", "Next",
    "Previous", "GoHome", "GoBack", "ShowGuideTab", "ShowGuide",
    "LeftShoulder", "RightShoulder",
  ]);

  function xboxTextCommand(raw) {
    const value = String(raw == null ? "" : raw).trim();
    if (!value) return "";
    return XBOX_TEXT_RESERVED.has(value) ? "text:" + value : value;
  }

  function getDefaultVolume() {
    const raw = localStorage.getItem(STORAGE_DEFAULT_VOLUME);
    if (raw == null || raw === "") return 50;
    const n = Number(raw);
    if (!Number.isFinite(n)) return 50;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  function setDefaultVolume(n) {
    if (n == null || n === "") {
      try { localStorage.removeItem(STORAGE_DEFAULT_VOLUME); } catch (_) {}
      return;
    }
    const v = Math.max(0, Math.min(100, Math.round(Number(n))));
    try { localStorage.setItem(STORAGE_DEFAULT_VOLUME, String(v)); } catch (_) {}
  }

  function roomName() {
    const name = CFG && typeof CFG.name === "string" ? CFG.name.trim() : "";
    return name;
  }

  function applyRoomName() {
    const name = roomName();
    if (!name) return;
    document.querySelectorAll("[data-room-name]").forEach((el) => {
      el.textContent = name;
    });
  }

  function applyShutdownCopy() {
    const title = $("shutdown-confirm-title");
    const hint = $("shutdown-confirm-hint");
    const shutdownTitle = CFG && typeof CFG.shutdownTitle === "string" ? CFG.shutdownTitle : "";
    const shutdownHint = CFG && typeof CFG.shutdownHint === "string" ? CFG.shutdownHint : "";
    if (title && shutdownTitle) title.textContent = shutdownTitle;
    if (hint && shutdownHint) hint.textContent = shutdownHint;
  }

  function syncAtvSettingsVisibility() {
    const show = !!(CFG && CFG.roles && CFG.roles.appletv);
    ["appletv-favorites-section", "appletv-blacklist-section"].forEach((id) => {
      const el = $(id);
      if (el) el.classList.toggle("hidden", !show);
    });
  }

  function activityIconSvg(icon, uid) {
    const id = String(uid || "x").replace(/[^a-zA-Z0-9_-]/g, "");
    if (icon === "disc") {
      return `<svg class="activity-icon disc" viewBox="0 0 24 24" overflow="visible" aria-hidden="true">
        <defs>
          <radialGradient id="disc-fill-${id}" cx="36%" cy="30%">
            <stop offset="0%" stop-color="var(--text)" stop-opacity="0.42"/>
            <stop offset="24%" stop-color="var(--accent)"/>
            <stop offset="52%" stop-color="var(--panel)"/>
            <stop offset="76%" stop-color="var(--accent)" stop-opacity="0.82"/>
            <stop offset="100%" stop-color="var(--bg)"/>
          </radialGradient>
        </defs>
        <circle cx="12" cy="12" r="10.5" fill="url(#disc-fill-${id})" stroke="var(--accent)" stroke-width="1.2"/>
        <circle cx="12" cy="12" r="8.2" fill="none" stroke="var(--accent-line-strong)" stroke-width="0.55"/>
        <circle cx="12" cy="12" r="3.35" fill="var(--panel)" stroke="var(--accent)" stroke-width="0.7"/>
        <circle cx="12" cy="12" r="1.3" fill="var(--bg)"/>
        <text x="12" y="18.28" text-anchor="middle" dominant-baseline="middle" fill="var(--accent)" font-size="3.35" font-weight="800" font-family="Arial, Helvetica, sans-serif">4K</text>
      </svg>`;
    }
    if (icon === "xbox") {
      return `<svg class="activity-icon xbox" viewBox="0 0 160 104" overflow="hidden" aria-hidden="true">
        <defs>
          <clipPath id="xbox-face-${id}"><path d="M42 22C48 10 64 7 80 7C96 7 112 10 118 22C124 34 130 48 134 62C137 72 136 84 128 90C120 94 116 86 114 76C112 68 102 65 80 65C58 65 48 68 46 76C44 86 40 94 32 90C24 84 23 72 26 62C30 48 36 34 42 22Z"/></clipPath>
        </defs>
        <path fill="var(--control)" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" d="M42 22C48 10 64 7 80 7C96 7 112 10 118 22C124 34 130 48 134 62C137 72 136 84 128 90C120 94 116 86 114 76C112 68 102 65 80 65C58 65 48 68 46 76C44 86 40 94 32 90C24 84 23 72 26 62C30 48 36 34 42 22Z"/>
        <g clip-path="url(#xbox-face-${id})">
          <circle cx="56" cy="28" r="6.4" fill="var(--bg)" stroke="var(--accent-line-strong)" stroke-width="1.1"/>
          <circle cx="56" cy="28" r="2.2" fill="var(--muted)"/>
          <path fill="var(--muted)" d="M53.1 42.6h5.8v4.6h4.6v5.8h-4.6v4.6h-5.8v-4.6h-4.6v-5.8h4.6z"/>
          <circle cx="80" cy="18" r="5.2" fill="var(--accent)"/>
          <rect x="66.2" y="31.2" width="4.6" height="2.4" rx="0.6" fill="var(--muted)"/>
          <rect x="89.2" y="31.2" width="4.6" height="2.4" rx="0.6" fill="var(--muted)"/>
          <circle cx="104" cy="25.2" r="2.7" fill="var(--face-y)"/>
          <circle cx="97.2" cy="32" r="2.7" fill="var(--face-x)"/>
          <circle cx="110.8" cy="32" r="2.7" fill="var(--face-b)"/>
          <circle cx="104" cy="38.8" r="2.7" fill="var(--face-a)"/>
          <circle cx="104" cy="51.5" r="6.4" fill="var(--bg)" stroke="var(--accent-line-strong)" stroke-width="1.1"/>
          <circle cx="104" cy="51.5" r="2.2" fill="var(--muted)"/>
        </g>
      </svg>`;
    }
    if (icon === "tv" || icon === "roku") {
      return `<svg class="activity-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="2.5" y="4.5" width="19" height="12.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/>
        <path d="M8 20h8M12 17v3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
      </svg>`;
    }
    return `<svg class="activity-icon" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/>
      <circle cx="12" cy="12" r="2.2" fill="currentColor"/>
    </svg>`;
  }

  function powerIconSvg() {
    return `<svg class="activity-icon power" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M12 3.2v8.2"/>
      <path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M7.05 6.2a8 8 0 1 0 9.9 0"/>
    </svg>`;
  }

  function bindActivityButtons(root) {
    root.querySelectorAll("[data-script]").forEach((btn) => {
      bindImmediate(btn, () => {
        if (btn.dataset.script === "shutdown") {
          openShutdownConfirm();
          return;
        }
        startScript(btn.dataset.script);
      });
    });
  }

  function renderActivityRow() {
    if (!activitiesEl) return;
    const tiles = ACTIVITIES.map((a) => {
      const icon = activityIconSvg(a.icon || "generic", a.id);
      return `<button type="button" class="activity" data-script="${host.esc(a.id)}" data-deck-ref="${host.esc(a.deck || "")}">${icon}<span>${host.esc(a.tile || a.label)}</span></button>`;
    }).join("");
    activitiesEl.innerHTML =
      `<div class="activity-scroll" id="activity-scroll">${tiles}</div>` +
      `<button type="button" class="activity danger power" data-script="shutdown" aria-label="Shutdown" title="Shutdown">${powerIconSvg()}</button>`;
    bindActivityButtons(activitiesEl);
    if (Controls && Controls.isIos && Controls.isIos()) {
      activitiesEl.querySelectorAll(".activity").forEach((el) => Controls.ensureHapticOverlay(el));
    }
  }

  function activityForScriptKey(key) {
    return ACTIVITY_BY_ID[key] || null;
  }

  function activityForLabel(label) {
    return ACTIVITY_BY_LABEL[label] || null;
  }

  function activeDeckId(settled, key) {
    if (key && activityForScriptKey(key)) {
      return activityForScriptKey(key).deck || null;
    }
    const act = activityForLabel(settled);
    return act && act.deck ? act.deck : null;
  }

  const MEDIA_KIND = {
    game: "Game",
    movie: "Movie",
    tvshow: "TV",
    episode: "Episode",
    music: "Music",
    channel: "App",
    video: "Video",
    app: "App",
  };

  host.CFG = CFG;
  host.$ = $;
  host.standalone = standalone;
  host.STORAGE_URL = STORAGE_URL;
  host.STORAGE_TOKEN = STORAGE_TOKEN;
  host.STORAGE_THEME = STORAGE_THEME;
  host.STORAGE_DEFAULT_VOLUME = STORAGE_DEFAULT_VOLUME;
  host.STORAGE_XBOX_FAVORITES = STORAGE_XBOX_FAVORITES;
  host.STORAGE_XBOX_BLACKLIST = STORAGE_XBOX_BLACKLIST;
  host.STORAGE_XBOX_CATALOG = STORAGE_XBOX_CATALOG;
  host.STORAGE_ATV_FAVORITES = STORAGE_ATV_FAVORITES;
  host.STORAGE_ATV_BLACKLIST = STORAGE_ATV_BLACKLIST;
  host.STORAGE_ATV_CATALOG = STORAGE_ATV_CATALOG;
  host.DEFAULT_XBOX_BLACKLIST = DEFAULT_XBOX_BLACKLIST;
  host.DEFAULT_ATV_BLACKLIST = DEFAULT_ATV_BLACKLIST;
  host.THEME_IDS = THEME_IDS;
  host.RECONNECT_UI_AFTER = RECONNECT_UI_AFTER;
  host.ACTIVITIES = ACTIVITIES;
  host.SCRIPT_KEYS = SCRIPT_KEYS;
  host.ACTIVITY_LABEL = ACTIVITY_LABEL;
  host.MEDIA_KIND = MEDIA_KIND;
  host.setupEl = setupEl;
  host.mainEl = mainEl;
  host.banner = banner;
  host.progressEl = progressEl;
  host.progressTitle = progressTitle;
  host.progressDetail = progressDetail;
  host.statusEl = statusEl;
  host.activityTitle = activityTitle;
  host.activitiesEl = activitiesEl;
  host.reconnectBtn = reconnectBtn;
  host.helpBtn = helpBtn;
  host.settingsSheet = settingsSheet;
  host.openSettingsBtn = openSettingsBtn;
  host.idleOpenSettingsBtn = idleOpenSettingsBtn;
  host.settingsBackBtn = settingsBackBtn;
  host.volume = volume;
  host.volumeLabel = volumeLabel;
  host.muteBtn = muteBtn;
  host.volUp = volUp;
  host.volDown = volDown;
  host.discState = discState;
  host.xboxState = xboxState;
  host.appletvState = appletvState;
  host.idleDeck = idleDeck;
  host.deviceSheet = deviceSheet;
  host.deviceBody = deviceBody;
  host.deviceTitle = deviceTitle;
  host.deviceKicker = deviceKicker;
  host.deviceLive = deviceLive;
  host.deviceBack = deviceBack;
  host.pending = pending;
  host.entityIds = entityIds;
  host.showNotice = showNotice;
  host.applyCacheFootnote = applyCacheFootnote;
  host.xboxTextCommand = xboxTextCommand;
  host.getDefaultVolume = getDefaultVolume;
  host.setDefaultVolume = setDefaultVolume;
  host.syncSettingsVolumeUi = syncSettingsVolumeUi;
  host.maybeApplyDefaultVolume = maybeApplyDefaultVolume;
  host.currentTheme = currentTheme;
  host.applyTheme = applyTheme;
  host.render = render;
  host.scalePadStacks = scalePadStacks;
  host.schedulePadScale = schedulePadScale;
  host.showMain = showMain;
  host.saveSetup = saveSetup;
  host.bindImmediate = bindImmediate;
  host.startScript = startScript;
  host.openShutdownConfirm = openShutdownConfirm;
  host.closeShutdownConfirm = closeShutdownConfirm;
  host.openSettings = openSettings;
  host.closeSettings = closeSettings;
  host.nudgeVolume = nudgeVolume;
  host.loadInjectedAuth = loadInjectedAuth;
  host.finishBoot = finishBoot;
  host.isOn = isOn;
  host.isAvrOn = isAvrOn;
  host.activityForScriptKey = activityForScriptKey;
  host.activityForLabel = activityForLabel;
  host.activeDeckId = activeDeckId;
  host.appLogoCropCache = new Map();

  window.TheaterHa.install(host);
  window.TheaterContracts.install(host);
  window.TheaterSheetsCore.install(host);
  window.TheaterLibrary.install(host);

  const xboxLib = host.createAppLibrary({
    favoritesKey: STORAGE_XBOX_FAVORITES,
    blacklistKey: STORAGE_XBOX_BLACKLIST,
    catalogKey: STORAGE_XBOX_CATALOG,
    defaultBlacklist: DEFAULT_XBOX_BLACKLIST,
    role: "xbox",
    idField: "productId",
    gridId: "xbox-apps-grid",
    openButtonId: "open-xbox-apps",
    sheetId: "xbox-apps-sheet",
    favoritesListId: "xbox-favorites-list",
    catalogHintId: "xbox-catalog-hint",
    blacklistListId: "xbox-blacklist-list",
    blacklistPickerId: "xbox-blacklist-picker",
    libraryPickerId: "xbox-library-picker",
    tileAttr: "data-xbox-app",
    tileDataset: "xboxApp",
    rowAttr: "data-product-id",
    rowDataset: "productId",
    moveAttr: "data-fav-move",
    moveDataset: "favMove",
    favRemoveAttr: "data-fav-remove",
    blRemoveAttr: "data-bl-remove",
    libIdAttr: "data-lib-id",
    libIdDataset: "libId",
    libLabelAttr: "data-lib-label",
    libLabelDataset: "libLabel",
    blIdAttr: "data-bl-id",
    blIdDataset: "blId",
    blLabelAttr: "data-bl-label",
    blLabelDataset: "blLabel",
    flatten: "playable",
    refresh: "folders",
    switcher: true,
    iconFallback: false,
    blacklistIcon: false,
    stripThumb: true,
    launch: "xbox",
    launchFailed: "Xbox app launch failed.",
    hintWakeRefresh: "Wake Xbox to refresh.",
    hintWakeLoad: "Wake the Xbox (or start Play Xbox once) to load apps.",
    hintLoading: "Loading Xbox library…",
    rerenderPicker: false,
    clearStripOnLibrary: false,
    clearStripOnFavoriteRemove: false,
    requireId: false,
    bindPickerArt: false,
  });

  const atvLib = host.createAppLibrary({
    favoritesKey: STORAGE_ATV_FAVORITES,
    blacklistKey: STORAGE_ATV_BLACKLIST,
    catalogKey: STORAGE_ATV_CATALOG,
    defaultBlacklist: DEFAULT_ATV_BLACKLIST,
    role: "appletv",
    idField: "bundleId",
    gridId: "appletv-apps-grid",
    openButtonId: "open-appletv-apps",
    sheetId: "appletv-apps-sheet",
    favoritesListId: "appletv-favorites-list",
    catalogHintId: "appletv-catalog-hint",
    blacklistListId: "appletv-blacklist-list",
    blacklistPickerId: "appletv-blacklist-picker",
    libraryPickerId: "appletv-library-picker",
    tileAttr: "data-atv-app",
    tileDataset: "atvApp",
    rowAttr: "data-bundle-id",
    rowDataset: "bundleId",
    moveAttr: "data-atv-fav-move",
    moveDataset: "atvFavMove",
    favRemoveAttr: "data-atv-fav-remove",
    blRemoveAttr: "data-atv-bl-remove",
    libIdAttr: "data-atv-lib-id",
    libIdDataset: "atvLibId",
    libLabelAttr: "data-atv-lib-label",
    libLabelDataset: "atvLibLabel",
    blIdAttr: "data-atv-bl-id",
    blIdDataset: "atvBlId",
    blLabelAttr: "data-atv-bl-label",
    blLabelDataset: "atvBlLabel",
    flatten: "app",
    refresh: "apps",
    switcher: false,
    iconFallback: true,
    blacklistIcon: true,
    stripThumb: false,
    launch: "appletv",
    launchFailed: "Apple TV app launch failed.",
    hintWakeRefresh: "Wake the Apple TV to refresh.",
    hintWakeLoad: "Wake the Apple TV (or start Watch Streaming once) to load apps.",
    hintLoading: "Loading Apple TV library…",
    rerenderPicker: true,
    clearStripOnLibrary: true,
    clearStripOnFavoriteRemove: true,
    requireId: true,
    bindPickerArt: true,
  });
  Object.assign(host, xboxLib, atvLib);

  function syncSettingsVolumeUi() {
    const slider = $("settings-default-volume");
    const label = $("settings-default-volume-label");
    if (!slider || !label) return;
    const v = getDefaultVolume();
    slider.value = String(v);
    label.textContent = v + "%";
  }

  function maybeApplyDefaultVolume(avr) {
    const state = avr && avr.state;
    // A blip through unavailable is not the receiver powering on.
    if (state === "off" || state === "standby") {
      defaultVolumeArmed = true;
      return;
    }
    if (!isAvrOn(state) || !defaultVolumeArmed || volumeBusy) return;
    defaultVolumeArmed = false;
    host.callService("media_player", "volume_set", {
      entity_id: CFG.roles.avr,
      volume_level: getDefaultVolume() / 100,
    }, false).catch(() => {
      defaultVolumeArmed = true;
    });
  }

  function currentTheme() {
    const id = document.documentElement.getAttribute("data-theme");
    return THEME_IDS.includes(id) ? id : "ember";
  }

  function applyTheme(id) {
    const theme = THEME_IDS.includes(id) ? id : "ember";
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem(STORAGE_THEME, theme); } catch (_) {}
    document.querySelectorAll("[data-look]").forEach((btn) => {
      btn.setAttribute("aria-pressed", btn.dataset.look === theme ? "true" : "false");
    });
  }

  function render() {
    if (mainEl.classList.contains("hidden")) return;
    if (startKey && Date.now() - startAt >= 2500 && !host.runningScriptKey()) startKey = null;
    const requiredMiss = host.unmet("required");
    if (host.contractFor() && !requiredMiss.length) {
      startKey = null;
      settleUntil = 0;
      settleNote = "";
    } else if (settleUntil && Date.now() > settleUntil && requiredMiss.length) {
      settleNote = "Not all devices reached the expected state. Tap Resync.";
    }

    const starting = host.isStarting();
    const key = host.startingKey();
    const activity = host.displayedActivity();
    activityTitle.textContent = activity;
    // An expiring notice floats so a failed press does not move the controls.
    const notice = activeNotice();
    const err = (authRejected ? "Home Assistant rejected the access token." : "")
      || ((states[CFG.helpers.error] || {}).state || "").trim()
      || settleNote;
    banner.textContent = err;
    banner.classList.toggle("hidden", !err);
    const noticeEl = $("notice");
    if (noticeEl) {
      noticeEl.textContent = notice;
      noticeEl.classList.toggle("hidden", !notice);
    }

    if (starting && key && (requiredMiss.length || !host.contractFor())) {
      const copy = host.progressCopy(key);
      progressTitle.textContent = copy[0];
      progressDetail.textContent = copy[1];
      progressEl.classList.remove("hidden");
    } else if (Date.now() < helpUntil) {
      progressTitle.textContent = "Help";
      progressDetail.textContent = "Restarting Lumagen output";
      progressEl.classList.remove("hidden");
    } else {
      progressEl.classList.add("hidden");
    }

    const avr = states[CFG.roles.avr] || {};
    const disc = states[CFG.roles.bluray] || {};
    const xbox = states[CFG.roles.xbox] || {};

    const bad = new Set(requiredMiss.concat(host.unmet("warn")).map((s) => s.role));
    const pills = host.visiblePills();
    const nextStatus = pills.map((spec) => {
      const role = (spec.roles && spec.roles[0]) || "";
      const primary = states[CFG.roles[role]] || {};
      return host.pill(spec.id, spec.label, primary.state, host.pillText(spec), (spec.roles || []).some((name) => bad.has(name)));
    }).join("");
    if (nextStatus !== statusHtml) {
      statusHtml = nextStatus;
      statusEl.innerHTML = nextStatus;
      if (Controls && Controls.isIos && Controls.isIos()) {
        statusEl.querySelectorAll("[data-device]").forEach((el) => Controls.ensureHapticOverlay(el));
      }
    }

    const settled = host.currentActivity();
    document.querySelectorAll(".activities [data-script], header [data-script]").forEach((btn) => {
      const scriptKey = btn.dataset.script;
      const act = activityForScriptKey(scriptKey);
      const active = !!(act && settled === act.label);
      btn.classList.toggle("active", active && !starting);
      btn.classList.toggle("starting", starting && key === scriptKey);
      btn.disabled = false;
    });

    const vol = avr.attributes && typeof avr.attributes.volume_level === "number"
      ? Math.round(avr.attributes.volume_level * 100)
      : null;
    if (!volumeBusy && vol !== null) {
      volume.value = String(vol);
      volumeLabel.textContent = vol + "%";
    } else if (vol === null) {
      volumeLabel.textContent = "—";
    }
    const muted = !!(avr.attributes && avr.attributes.is_volume_muted);
    muteBtn.textContent = muted ? "Muted" : "Mute";
    muteBtn.classList.toggle("muted", muted);
    const avrOn = isAvrOn(avr);
    volume.disabled = !avrOn;
    muteBtn.disabled = !avrOn;
    volUp.disabled = !avrOn;
    volDown.disabled = !avrOn;
    if (helpBtn && hasLumagenHelp) {
      const processorOn = CFG.roles.processor
        ? (states[CFG.roles.processor] || {}).state === "on"
        : true;
      helpBtn.disabled = !processorOn;
      helpBtn.classList.toggle("busy", Date.now() < helpUntil);
    }

    const deckId = activeDeckId(settled, key);
    document.querySelectorAll("[data-deck]").forEach((el) => {
      el.classList.toggle("hidden", !deckId || el.dataset.deck !== deckId);
    });
    if (idleDeck) idleDeck.classList.toggle("hidden", !!deckId);

    xboxState.textContent = xbox.state || "—";
    discState.textContent = disc.state || "—";
    const atvPlaying = CFG.roles.appletv ? (states[CFG.roles.appletv] || {}) : {};
    if (appletvState) appletvState.textContent = atvPlaying.state || "—";
    host.fillNowPlaying("xbox", xbox);
    host.fillNowPlaying("disc", disc);
    host.fillNowPlaying("appletv", atvPlaying);
    const xboxReady = isOn(xbox.state);
    document.querySelectorAll("[data-xbox]").forEach((btn) => {
      btn.disabled = !xboxReady;
    });
    document.querySelectorAll(".xbox-type input, .xbox-type button").forEach((el) => {
      el.disabled = !xboxReady;
    });
    host.renderXboxAppsStrip();
    host.renderAtvAppsStrip();
    maybeApplyDefaultVolume(avr);
    host.maybeRefreshXboxCatalog();
    host.maybeRefreshAtvCatalog();
    document.querySelectorAll("[data-disc]").forEach((btn) => {
      btn.disabled = !disc.state || disc.state === "unavailable";
    });
    const appletvRemote = CFG.roles.appletvRemote;
    const appletvReady = !!(appletvRemote && states[appletvRemote] && states[appletvRemote].state !== "unavailable");
    document.querySelectorAll("[data-appletv]").forEach((btn) => {
      btn.disabled = !appletvReady;
    });
    if (sheetDevice) host.renderSheet();
    else if (deviceSheet) deviceSheet.classList.add("hidden");
    schedulePadScale();
  }

  function scalePadStacks() {
    document.querySelectorAll(".abxy-wrap, .disc-nav").forEach((wrap) => {
      const stack = wrap.querySelector(".pad-stack, .disc-pad-stack");
      if (!stack || wrap.closest(".hidden")) return;
      // Prefer zoom over transform:scale so layout boxes and touch
      // hit-testing stay aligned with the visible ABXY / D-pad (Safari).
      const cs = window.getComputedStyle(wrap);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const available = wrap.clientHeight - padY;
      const current = parseFloat(stack.style.zoom);
      const zoomed = Number.isFinite(current) && current > 0 && current < 1;
      let natural = Number(stack.dataset.padNatural);
      if (!zoomed) {
        natural = stack.offsetHeight;
        if (natural >= 8) stack.dataset.padNatural = String(natural);
      }
      if (!(natural >= 8) || available < 8) return;
      const s = Math.min(1, available / natural);
      const next = s < 1 ? String(Math.round(s * 1000) / 1000) : "";
      if ((stack.style.zoom || "") === next) return;
      stack.style.transform = "none";
      stack.style.marginBlock = "0";
      stack.style.zoom = next;
    });
  }

  let padScaleFrame = 0;
  function schedulePadScale() {
    if (padScaleFrame) return;
    padScaleFrame = requestAnimationFrame(() => {
      padScaleFrame = 0;
      scalePadStacks();
    });
  }

  let backgrounded = document.visibilityState === "hidden";

  function showMain() {
    setupEl.classList.add("hidden");
    mainEl.classList.remove("hidden");
    wantLive = true;
    reconnectAttempt = 0;
    host.connectWs();
  }

  function saveSetup() {
    const err = $("setup-error");
    err.classList.add("hidden");
    haUrl = $("ha-url").value.trim().replace(/\/$/, "");
    token = $("ha-token").value.trim();
    const probe = new WebSocket(host.wsUrl());
    const timer = setTimeout(() => {
      probe.close();
      err.textContent = "Could not reach Home Assistant WebSocket.";
      err.classList.remove("hidden");
    }, 8000);
    probe.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === "auth_required") {
        probe.send(JSON.stringify({ type: "auth", access_token: token }));
      }
      if (msg.type === "auth_ok") {
        clearTimeout(timer);
        probe.close();
        localStorage.setItem(STORAGE_URL, haUrl);
        localStorage.setItem(STORAGE_TOKEN, token);
        showMain();
      }
      if (msg.type === "auth_invalid") {
        clearTimeout(timer);
        probe.close();
        err.textContent = "Token rejected. Create a new long-lived token in HA.";
        err.classList.remove("hidden");
      }
    });
    probe.addEventListener("error", () => {
      clearTimeout(timer);
      err.textContent = "Could not connect. Check URL.";
      err.classList.remove("hidden");
    });
  }

  const Controls = window.TheaterControls;
  host.Controls = Controls;
  function bindImmediate(el, fn) {
    if (Controls && Controls.bindImmediate) {
      Controls.bindImmediate(el, fn);
      return;
    }
    el.addEventListener("click", (e) => {
      if (el.disabled) return;
      fn(e);
    });
  }

  function startScript(key) {
    if (key === "shutdown") {
      const running = host.runningScriptKey();
      if (running === "shutdown" || startKey === "shutdown") {
        closeShutdownConfirm();
        return;
      }
      const idle = CONTRACTS.Idle;
      const alreadyOff = !running
        && idle
        && (idle.required || []).concat(idle.warn || []).every((spec) => host.specOk(states[CFG.roles[spec.role]] || {}, spec));
      if (alreadyOff) {
        closeShutdownConfirm();
        startKey = null;
        settleUntil = 0;
        host.callService("input_select", "select_option", {
          entity_id: CFG.helpers.activity,
          option: "Idle",
        }, false).catch(() => {});
        render();
        return;
      }
    }
    if (host.runningScriptKey() === key || startKey === key) return;
    startKey = key;
    startAt = Date.now();
    settleUntil = Date.now() + 180000;
    settleNote = "";
    noticeText = "";
    noticeUntil = 0;
    render();
    host.callService("script", "turn_on", { entity_id: CFG.scripts[key] }, false).catch(() => {
      startKey = null;
      showNotice("Could not start activity.");
    });
  }

  const shutdownConfirm = $("shutdown-confirm");
  function openShutdownConfirm() {
    shutdownConfirm.classList.remove("hidden");
  }
  function closeShutdownConfirm() {
    shutdownConfirm.classList.add("hidden");
  }

  function openSettings() {
    if (!settingsSheet) return;
    settingsSheet.classList.remove("hidden");
    syncSettingsVolumeUi();
    host.renderFavoritesSettings();
    host.renderBlacklistSettings();
    host.renderAtvFavoritesSettings();
    host.renderAtvBlacklistSettings();
    host.refreshXboxAppCatalog().then(() => {
      host.renderFavoritesSettings();
      host.renderBlacklistSettings();
      host.renderLibraryPicker();
      host.renderBlacklistPicker();
      host.renderXboxAppsStrip();
    });
    host.refreshAtvCatalog().then(() => {
      host.renderAtvFavoritesSettings();
      host.renderAtvBlacklistSettings();
      host.renderAtvLibraryPicker();
      host.renderAtvBlacklistPicker();
      host.renderAtvAppsStrip();
    });
  }

  function closeSettings() {
    if (!settingsSheet) return;
    settingsSheet.classList.add("hidden");
  }

  $("save-setup").addEventListener("click", saveSetup);
  $("reconnect").addEventListener("click", () => {
    authRejected = false;
    wantLive = true;
    reconnectAttempt = 0;
    host.setLive(false);
    host.connectWs();
    render();
  });
  if (openSettingsBtn) bindImmediate(openSettingsBtn, openSettings);
  if (idleOpenSettingsBtn) bindImmediate(idleOpenSettingsBtn, openSettings);
  if (settingsBackBtn) bindImmediate(settingsBackBtn, closeSettings);
  if (settingsSheet) {
    settingsSheet.addEventListener("click", (ev) => {
      if (ev.target === settingsSheet) closeSettings();
    });
  }
  const openXboxAppsBtn = $("open-xbox-apps");
  const xboxAppsBackBtn = $("xbox-apps-back");
  const xboxAppsSheet = $("xbox-apps-sheet");
  if (openXboxAppsBtn) bindImmediate(openXboxAppsBtn, host.openXboxAppsSheet);
  if (xboxAppsBackBtn) bindImmediate(xboxAppsBackBtn, host.closeXboxAppsSheet);
  if (xboxAppsSheet) {
    xboxAppsSheet.addEventListener("click", (ev) => {
      if (ev.target === xboxAppsSheet) host.closeXboxAppsSheet();
    });
  }
  const openAtvAppsBtn = $("open-appletv-apps");
  const atvAppsBackBtn = $("appletv-apps-back");
  const atvAppsSheet = $("appletv-apps-sheet");
  if (openAtvAppsBtn) bindImmediate(openAtvAppsBtn, host.openAtvAppsSheet);
  if (atvAppsBackBtn) bindImmediate(atvAppsBackBtn, host.closeAtvAppsSheet);
  if (atvAppsSheet) {
    atvAppsSheet.addEventListener("click", (ev) => {
      if (ev.target === atvAppsSheet) host.closeAtvAppsSheet();
    });
  }
  const addAtvFavBtn = $("appletv-favorites-add");
  if (addAtvFavBtn) {
    bindImmediate(addAtvFavBtn, () => {
      const picker = $("appletv-library-picker");
      if (!picker) return;
      const open = picker.classList.contains("hidden");
      picker.classList.toggle("hidden", !open);
      if (open) {
        const blPicker = $("appletv-blacklist-picker");
        if (blPicker) blPicker.classList.add("hidden");
        host.refreshAtvCatalog().then(() => {
          host.renderAtvLibraryPicker();
          host.renderAtvFavoritesSettings();
        });
        host.renderAtvLibraryPicker();
      }
    });
  }
  const addAtvBlBtn = $("appletv-blacklist-add");
  if (addAtvBlBtn) {
    bindImmediate(addAtvBlBtn, () => {
      const picker = $("appletv-blacklist-picker");
      if (!picker) return;
      const open = picker.classList.contains("hidden");
      picker.classList.toggle("hidden", !open);
      if (open) {
        const favPicker = $("appletv-library-picker");
        if (favPicker) favPicker.classList.add("hidden");
        host.refreshAtvCatalog().then(() => {
          host.renderAtvBlacklistPicker();
          host.renderAtvBlacklistSettings();
        });
        host.renderAtvBlacklistPicker();
      }
    });
  }
  const settingsVol = $("settings-default-volume");
  if (settingsVol) {
    settingsVol.addEventListener("input", () => {
      const v = Number(settingsVol.value);
      setDefaultVolume(v);
      const label = $("settings-default-volume-label");
      if (label) label.textContent = v + "%";
      defaultVolumeArmed = true;
    });
  }
  const clearDefaultVol = $("settings-clear-default-volume");
  if (clearDefaultVol) {
    bindImmediate(clearDefaultVol, () => {
      setDefaultVolume(null);
      syncSettingsVolumeUi();
      defaultVolumeArmed = true;
    });
  }
  const addFavBtn = $("xbox-favorites-add");
  if (addFavBtn) {
    bindImmediate(addFavBtn, () => {
      const picker = $("xbox-library-picker");
      if (!picker) return;
      const open = picker.classList.contains("hidden");
      picker.classList.toggle("hidden", !open);
      if (open) {
        const blPicker = $("xbox-blacklist-picker");
        if (blPicker) blPicker.classList.add("hidden");
        host.refreshXboxAppCatalog().then(() => {
          host.renderLibraryPicker();
          host.renderFavoritesSettings();
        });
        host.renderLibraryPicker();
      }
    });
  }
  const addBlBtn = $("xbox-blacklist-add");
  if (addBlBtn) {
    bindImmediate(addBlBtn, () => {
      const picker = $("xbox-blacklist-picker");
      if (!picker) return;
      const open = picker.classList.contains("hidden");
      picker.classList.toggle("hidden", !open);
      if (open) {
        const favPicker = $("xbox-library-picker");
        if (favPicker) favPicker.classList.add("hidden");
        host.refreshXboxAppCatalog().then(() => {
          host.renderBlacklistPicker();
          host.renderBlacklistSettings();
        });
        host.renderBlacklistPicker();
      }
    });
  }
  if (helpBtn && hasLumagenHelp) {
    bindImmediate(helpBtn, () => {
      helpUntil = Date.now() + 4000;
      render();
      host.callService("button", "press", { entity_id: CFG.roles.lumagenRestart }, false).catch(() => {
        helpUntil = 0;
        showNotice("Lumagen output restart failed.");
      });
    });
  }

  syncAtvSettingsVisibility();
  renderActivityRow();
  document.querySelectorAll("header [data-script]").forEach((btn) => {
    bindImmediate(btn, () => {
      startScript(btn.dataset.script);
    });
  });
  bindImmediate($("shutdown-cancel"), closeShutdownConfirm);
  bindImmediate($("shutdown-ok"), () => {
    closeShutdownConfirm();
    startScript("shutdown");
  });
  shutdownConfirm.addEventListener("pointerdown", (e) => {
    if (e.target === shutdownConfirm) closeShutdownConfirm();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!shutdownConfirm.classList.contains("hidden")) {
      closeShutdownConfirm();
      return;
    }
    const xboxSheet = $("xbox-apps-sheet");
    if (xboxSheet && !xboxSheet.classList.contains("hidden")) {
      host.closeXboxAppsSheet();
      return;
    }
    const atvSheet = $("appletv-apps-sheet");
    if (atvSheet && !atvSheet.classList.contains("hidden")) {
      host.closeAtvAppsSheet();
      return;
    }
    if (deviceSheet && !deviceSheet.classList.contains("hidden")) {
      host.closeSheet();
      return;
    }
    if (settingsSheet && !settingsSheet.classList.contains("hidden")) closeSettings();
  });

  volume.addEventListener("input", () => {
    volumeBusy = true;
    volumeLabel.textContent = volume.value + "%";
  });
  volume.addEventListener("change", async () => {
    try {
      await host.callService("media_player", "volume_set", {
        entity_id: CFG.roles.avr,
        volume_level: Number(volume.value) / 100,
      });
    } catch (_) {
      showNotice("Volume change failed.");
    } finally {
      volumeBusy = false;
    }
  });
  bindImmediate(muteBtn, async () => {
    const avr = states[CFG.roles.avr] || {};
    const muted = !!(avr.attributes && avr.attributes.is_volume_muted);
    try {
      await host.callService("media_player", "volume_mute", {
        entity_id: CFG.roles.avr,
        is_volume_muted: !muted,
      });
    } catch (_) {
      showNotice("Volume change failed.");
    }
  });

  async function nudgeVolume(service) {
    try {
      await host.callService("media_player", service, { entity_id: CFG.roles.avr });
    } catch (_) {
      showNotice("Volume change failed.");
    }
  }
  bindImmediate(volUp, () => nudgeVolume("volume_up"));
  bindImmediate(volDown, () => nudgeVolume("volume_down"));
  bindImmediate(deviceBack, host.closeSheet);
  statusEl.addEventListener("pointerdown", (e) => {
    const pillEl = e.target.closest("[data-device]");
    if (!pillEl) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pillEl._pressSent = true;
    host.openSheet(pillEl.dataset.device);
  });
  statusEl.addEventListener("click", (e) => {
    const pillEl = e.target.closest("[data-device]");
    if (!pillEl || pillEl._pressSent) {
      if (pillEl) pillEl._pressSent = false;
      return;
    }
    host.openSheet(pillEl.dataset.device);
  });

  ["xbox-art", "disc-art", "appletv-art"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("error", () => {
      el.classList.add("hidden");
      delete el.dataset.src;
    });
  });

  document.querySelectorAll("[data-disc]").forEach((btn) => {
    bindImmediate(btn, () => {
      host.callService("remote", "send_command", {
        entity_id: CFG.roles.blurayRemote,
        command: btn.dataset.disc,
      }, false).catch(() => {
        showNotice("Panasonic command failed.");
      });
    });
  });

  document.querySelectorAll("[data-xbox]").forEach((btn) => {
    bindImmediate(btn, () => {
      host.callService("remote", "send_command", {
        entity_id: CFG.roles.xboxRemote,
        command: btn.dataset.xbox,
      }, false).catch(() => {
        showNotice("Xbox command failed.");
      });
    });
  });

  document.querySelectorAll("[data-appletv]").forEach((btn) => {
    bindImmediate(btn, () => {
      const entity = CFG.roles.appletvRemote;
      if (!entity) return;
      host.callService("remote", "send_command", {
        entity_id: entity,
        command: btn.dataset.appletv,
      }, false).catch(() => {
        showNotice("Apple TV command failed.");
      });
    });
  });

  applyTheme(currentTheme());
  document.querySelectorAll("[data-look]").forEach((btn) => {
    bindImmediate(btn, () => {
      applyTheme(btn.dataset.look);
    });
  });

  document.addEventListener("submit", (ev) => {
    const form = ev.target && ev.target.closest ? ev.target.closest(".xbox-type") : null;
    if (!form) return;
    ev.preventDefault();
    const input = form.querySelector("input");
    const command = xboxTextCommand(input && input.value);
    if (!command) return;
    host.callService("remote", "send_command", {
      entity_id: CFG.roles.xboxRemote,
      command,
    }, false).then(() => {
      if (input) input.value = "";
    }).catch(() => {
      showNotice("Xbox command failed.");
    });
  });

  async function loadInjectedAuth() {
    try {
      const res = await fetch("/auth.json", { cache: "no-store" });
      if (!res.ok) return;
      const auth = await res.json();
      if (auth && CFG) {
        if (auth.haUrl) CFG.haUrl = auth.haUrl;
        if (auth.token) CFG.token = auth.token;
      }
    } catch (_) {}
    try {
      const cres = await fetch("contracts.json?v=115");
      if (cres.ok) CONTRACTS = await cres.json();
    } catch (_) {}
  }

  function finishBoot() {
    const boot = $("boot");
    if (boot) boot.classList.add("hidden");
    haUrl = ((CFG && CFG.haUrl) || localStorage.getItem(STORAGE_URL) || host.defaultHaUrl()).replace(/\/$/, "");
    token = (CFG && CFG.token) || localStorage.getItem(STORAGE_TOKEN) || "";
    $("ha-url").value = haUrl;
    if (token) showMain();
    else setupEl.classList.remove("hidden");
  }

  loadInjectedAuth().then(finishBoot);
  const tickTimer = setInterval(() => {
    if (mainEl.classList.contains("hidden")) return;
    const needsRender = !!(startKey || host.runningScriptKey() || Date.now() < helpUntil || host.isSettling() || (noticeText && Date.now() >= noticeUntil));
    if (host.mediaTicking() && !needsRender) host.tickClocks();
    else if (needsRender) render();
  }, 400);
  if (tickTimer && typeof tickTimer.unref === "function") tickTimer.unref();

  let padObserver = null;
  if (typeof ResizeObserver === "function") {
    padObserver = new ResizeObserver(() => schedulePadScale());
    document.querySelectorAll(".abxy-wrap, .disc-nav, #main, .stage").forEach((el) => {
      padObserver.observe(el);
    });
  }
  window.addEventListener("resize", schedulePadScale);
  window.addEventListener("orientationchange", schedulePadScale);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", schedulePadScale);
  }
  document.addEventListener("visibilitychange", host.onVisibility);
  window.addEventListener("pageshow", host.onPageShow);
  window.addEventListener("focus", host.ensureConnected);
  window.addEventListener("online", host.ensureConnected);
  document.addEventListener("resume", host.onWake);

  bindHost("padScaleFrame", () => padScaleFrame, (value) => { padScaleFrame = value; });
  bindHost("backgrounded", () => backgrounded, (value) => { backgrounded = value; });
  bindHost("padObserver", () => padObserver, (value) => { padObserver = value; });
  window.__theater = host;
  window.TheaterApp = {
    stop() {
      wantLive = false;
      host.clearReconnectTimer();
      clearInterval(tickTimer);
      if (padObserver) padObserver.disconnect();
      window.removeEventListener("resize", schedulePadScale);
      window.removeEventListener("orientationchange", schedulePadScale);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener("resize", schedulePadScale);
      }
      document.removeEventListener("visibilitychange", host.onVisibility);
      window.removeEventListener("pageshow", host.onPageShow);
      window.removeEventListener("focus", host.ensureConnected);
      window.removeEventListener("online", host.ensureConnected);
      document.removeEventListener("resume", host.onWake);
      if (ws) {
        try { ws.close(); } catch (_) {}
        ws = null;
      }
    },
  };
})();
