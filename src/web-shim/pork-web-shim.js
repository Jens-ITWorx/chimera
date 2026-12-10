// Chimera web shim: the browser counterpart of preload.js. In the server app the renderer talks to
// window.pork exactly as in Electron; this file implements that API over the server's HTTP command
// API (/api/commands/<name>), the streamed upload routes and the /ws event socket.
//
// This readable file is the source of truth. renderer/pork-web-shim.js is generated from it:
//   npm run build:shim
// A test fails when the generated file drifts from this source. Most methods are one-line
// mappings from a renderer method to a server command; the helpers above the table hold the
// shared transport, binary encoding, download and file-picker logic.
!function() {
  "use strict";
  if (window.pork) return;
  let csrfToken = null;
  function transportError(response, submitted = false) {
    const key = submitted ? 'transport.outcomeUnknown' : 'transport.unavailable';
    const fallback = submitted ? 'Chimera did not confirm the result. Check the existing task before trying the action again.' : 'Chimera is temporarily unavailable. Reconnect or reload and try again.';
    return Object.assign(new Error(window.t?.(key, fallback) || fallback), {
      code: submitted ? 'CHIMERA_OUTCOME_UNKNOWN' : 'CHIMERA_UNAVAILABLE',
      status: Number(response?.status || 0), outcomeUnknown: submitted,
    });
  }
  async function responseJson(response, submitted = false) {
    let value;
    try { value = await response.json(); } catch { throw transportError(response, submitted); }
    if (!value || typeof value !== 'object') throw transportError(response, submitted);
    return value;
  }
  // Retry only the read-only bootstrap status. A failed POST is never replayed
  // here: only the existing typed pre-dispatch CSRF rejection permits replay.
  async function authStatus() {
    for (let attempt = 0; attempt < 3; attempt++) {
      let response;
      try { response = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' }); }
      catch { if (attempt === 2) throw transportError(null); }
      if (response && response.status < 500) {
        if (response.status === 401) throw location.replace('/server-login.html'), new Error('Authentication required');
        return responseJson(response);
      }
      if (attempt === 2) throw transportError(response);
      await new Promise(resolve => setTimeout(resolve, 300 * 2 ** attempt));
    }
  }
  const authReady = authStatus().then(a => {
    if (!a.authenticated) throw location.replace('/server-login.html'), new Error('Authentication required');
    return csrfToken = a.csrfToken, a;
  }), listeners = new Map;
  let socket = null;
  function toBase64(e) {
    let t = "";
    for (let a = 0; a < e.length; a += 32768) t += String.fromCharCode(...e.subarray(a, a + 32768));
    return btoa(t);
  }
  function encodeBinary(e) {
    if (null == e) return e;
    if (e instanceof ArrayBuffer) return {
      __porkBinary: true,
      base64: toBase64(new Uint8Array(e))
    };
    if (ArrayBuffer.isView(e)) return {
      __porkBinary: true,
      base64: toBase64(new Uint8Array(e.buffer, e.byteOffset, e.byteLength))
    };
    if (Array.isArray(e)) return e.map(e => encodeBinary(e));
    if ("object" == typeof e) {
      const t = {};
      for (const [a, o] of Object.entries(e)) t[a] = encodeBinary(o);
      return t;
    }
    return e;
  }
  function decodeBinary(e) {
    if (!e || "object" != typeof e) return e;
    if (true === e.__porkBinary && "string" == typeof e.base64) return function(e) {
      const t = atob(e), a = new Uint8Array(t.length);
      for (let e = 0; e < t.length; e++) a[e] = t.charCodeAt(e);
      return a;
    }(e.base64);
    if (Array.isArray(e)) return e.map(e => decodeBinary(e));
    const t = {};
    for (const [a, o] of Object.entries(e)) t[a] = decodeBinary(o);
    return t;
  }
  // A command that takes longer than 15 s says so instead of a silent "Loading…"; showToast() folds
  // repeats of the same notice into one.
  async function invoke(a, ...o) {
    const slow = setTimeout(() => window.showToast?.(window.t?.("command.slow")), 15e3);
    try { return await invokeOnce(a, ...o); } finally { clearTimeout(slow); }
  }
  async function invokeOnce(a, ...o) {
    const initialSession = await authReady;
    const body = JSON.stringify({args: encodeBinary(o)});
    for (let attempt = 0; attempt < 2; attempt++) {
    const sentToken = csrfToken;
    let s;
    try { s = await fetch(`/api/commands/${encodeURIComponent(a)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": sentToken
      },
      body
    }); } catch { throw transportError(null, true); }
    let n;
    if (401 === s.status) {
      try { n = await s.json(); }
      catch { throw location.replace("/server-login.html"), new Error("Authentication required"); }
      // A valid session can lack sufficiently recent authentication for step-up.
      // Sending it to login bounces straight back Home and discards current work.
      if (a !== "session:expert-mode" || n?.code !== "EXPERT_REAUTH_REQUIRED") throw location.replace("/server-login.html"), new Error("Authentication required");
    } else n = await responseJson(s, true);
    if (typeof n?.ok !== "boolean") throw transportError(s, true);
    if (attempt === 0 && s.status === 403 && n?.code === "CSRF_TOKEN_MISMATCH" && n.preDispatch === true) {
      await refreshCommandCsrf(initialSession, sentToken);
      continue;
    }
    if (!s.ok || !n.ok) {
      const e = new Error(n.error || "IPC error");
      throw e.status = s.status, e.code = n.code || "COMMAND_FAILED", e.expected = [ "NOT_CONFIGURED", "UNAVAILABLE", "UPSTREAM_UNAVAILABLE" ].includes(e.code), 
      e;
    }
    return decodeBinary(n.result);
    }
  }
  let commandCsrfRefresh = null;
  async function refreshCommandCsrf(initialSession, rejectedToken) {
    if (csrfToken !== rejectedToken) return;
    if (!commandCsrfRefresh) commandCsrfRefresh = (async () => {
      const session = await authStatus();
      if (!initialSession?.username || session?.authenticated !== true || session.username !== initialSession.username
        || typeof session.csrfToken !== "string" || !/^[a-zA-Z0-9_-]{16,256}$/.test(session.csrfToken)) {
        throw Object.assign(new Error(window.t?.("session.changed") || "Your sign-in changed. Reload Chimera before trying again."), {code:"SESSION_CHANGED"});
      }
      csrfToken = session.csrfToken;
    })().finally(() => { commandCsrfRefresh = null; });
    await commandCsrfRefresh;
  }
  async function api(a, {method: o = "GET", body: s} = {}) {
    await authReady;
    const r = {
      "X-CSRF-Token": csrfToken
    };
    undefined !== s && (r["Content-Type"] = "application/json");
    let i;
    try { i = await fetch(a, {
      method: o,
      credentials: "same-origin",
      headers: r,
      body: undefined === s ? undefined : JSON.stringify(s)
    }); } catch { throw transportError(null, !["GET", "HEAD"].includes(o.toUpperCase())); }
    if (401 === i.status) throw location.replace("/server-login.html"), new Error("Authentication required");
    const n = await responseJson(i, !["GET", "HEAD"].includes(o.toUpperCase()));
    if (!i.ok || false === n.ok) throw Object.assign(new Error(n.error || `HTTP ${i.status}`), { status: i.status, code: n.code || "API_FAILED" });
    return n;
  }
  function cacheUrl(e) {
    return "string" == typeof e && e.startsWith("pork-cache://") ? "/pork-cache/" + e.slice(13) : e;
  }
  async function triggerDownload(e) {
    const t = await e;
    if (t?.downloadUrl) {
      const e = document.createElement("a");
      e.href = t.downloadUrl, e.download = t.filename || "", e.style.display = "none", 
      document.body.appendChild(e), e.click(), e.remove();
    }
    return t;
  }
  async function downloadFileName(e) {
    const t = await triggerDownload(e);
    return t?.filename || t;
  }
  function pickFile(e = "") {
    return new Promise((t, a) => {
      const o = document.createElement("input");
      o.type = "file", o.accept = e, o.style.display = "none", o.addEventListener("change", async () => {
        try {
          const e = o.files?.[0];
          t(e ? {
            filename: e.name,
            data: new Uint8Array(await e.arrayBuffer())
          } : null);
        } catch (e) {
          a(e);
        } finally {
          o.remove();
        }
      }, {
        once: true
      }), o.addEventListener("cancel", () => {
        o.remove(), t(null);
      }, {
        once: true
      }), document.body.appendChild(o), o.click();
    });
  }
  function stagedPickFile(e = "") {
    return new Promise(t => {
      const a = document.createElement("input");
      a.type = "file", a.accept = e, a.style.display = "none", a.addEventListener("change", () => {
        t(a.files?.[0] || null), a.remove();
      }, {
        once: true
      }), a.addEventListener("cancel", () => {
        a.remove(), t(null);
      }, {
        once: true
      }), document.body.appendChild(a), a.click();
    });
  }
  async function stagedUploadFile(a) {
    const s = await window.pork.importUploadCreate([ {
      relativePath: a.name,
      size: a.size
    } ]), r = s.files[0];
    let i = 0;
    for (;i < a.size; ) {
      const o = a.slice(i, Math.min(a.size, i + 4194304)), c = await crypto.subtle.digest("SHA-256", await o.arrayBuffer()), l = Array.from(new Uint8Array(c), e => e.toString(16).padStart(2, "0")).join(""), p = await window.pork.importUploadChunk(s.id, r.id, i, o, l);
      i = Number(p.files.find(e => e.id === r.id).offset);
    }
    return {
      uploadSessionId: s.id,
      fileId: r.id
    };
  }
  function pickFiles(e = "") {
    return new Promise((t, a) => {
      const o = document.createElement("input");
      o.type = "file", o.multiple = true, o.accept = e, o.style.display = "none", o.addEventListener("change", async () => {
        try {
          const e = [ ...o.files || [] ];
          t(await Promise.all(e.map(async e => ({
            name: e.name,
            data: new Uint8Array(await e.arrayBuffer())
          }))));
        } catch (e) {
          a(e);
        } finally {
          o.remove();
        }
      }, {
        once: true
      }), o.addEventListener("cancel", () => {
        o.remove(), t([]);
      }, {
        once: true
      }), document.body.appendChild(o), o.click();
    });
  }
  const translate = (e, t) => window.t?.(e, t) || t;
  async function promptServerPath(e, t) {
    if (typeof window.showPrompt !== "function") return null;
    const a = await window.showPrompt(`${e}\n\n${translate("shim.volumeHint", "Use a path that is mounted as a volume in the Chimera container.")}`, t || "/data");
    return null != a && String(a).trim() ? String(a).trim() : null;
  }
  function rewriteSrcSetter(e) {
    const t = Object.getOwnPropertyDescriptor(e, "src");
    if (!t || !t.set) return;
    const a = t.set;
    Object.defineProperty(e, "src", {
      ...t,
      set(e) {
        a.call(this, cacheUrl(e));
      }
    });
  }
  // Backoff 1-30 s; after a drop, views refresh on chimera:reconnected.
  let reconnectDelay = 1e3, wasConnected = !1;
  !function e() {
    const t = "https:" === location.protocol ? "wss:" : "ws:";
    socket = new WebSocket(`${t}//${location.host}/ws`), socket.onopen = () => {
      reconnectDelay = 1e3, wasConnected && window.dispatchEvent(new Event("chimera:reconnected")), wasConnected = !0;
    }, socket.onmessage = e => {
      try {
        const {channel: t, args: o} = JSON.parse(e.data), s = listeners.get(t);
        if (s) for (const e of s) e(...o || []);
      } catch (e) {}
    }, socket.onclose = () => {
      setTimeout(e, reconnectDelay * (.8 + .4 * Math.random())), reconnectDelay = Math.min(3e4, 2 * reconnectDelay);
    }, socket.onerror = () => {
      try {
        socket.close();
      } catch (e) {}
    };
  }(), rewriteSrcSetter(HTMLVideoElement.prototype), rewriteSrcSetter(HTMLImageElement.prototype);
  const ecosystemRead = name => () => invoke("ecosystem:" + name);
  const ecosystemWrite = name => input => invoke("ecosystem:" + name, input);
  const originalSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(e, t) {
    return "src" === e && (t = cacheUrl(t)), originalSetAttribute.call(this, e, t);
  }, window.pork = {
    isWebMode: true,
    minimize: () => {},
    maximize: () => {},
    close: () => {},
    getSettings: () => invoke("settings:get"),
    setSettings: e => invoke("settings:set", e),
    isAdmin: () => Promise.resolve(true),
    ftpConnect: e => invoke("ftp:connect", e),
    ftpDisconnect: () => invoke("ftp:disconnect"),
    ftpStatus: () => invoke("ftp:status"),
    ftpScan: () => invoke("ftp:scan"),
    ftpDownload: e => invoke("ftp:download", e),
    ftpDownloadFolder: e => invoke("ftp:download-folder", {
      game_id: e
    }),
    ftpUpload: e => invoke("ftp:upload", e),
    ftpInstallPfs: e => invoke("ftp:install-pfs", e),
    ftpListDir: e => invoke("ftp:list-dir", {
      path: e
    }),
    ftpFindGame: e => invoke("ftp:find-game", {
      game_id: e
    }),
    ftpDeleteGame: (e, t) => invoke("ftp:delete-game", {
      game_id: e,
      confirmation: t
    }),
    ftpDownloadFile: e => invoke("ftp:download-file", {
      remotePath: e
    }),
    ftpDeleteFile: (e, t) => invoke("ftp:delete-file", {
      remotePath: e,
      confirmation: t
    }),
    listGames: e => invoke("db:games:list", e),
    listLibraryTitles: e => invoke("library:titles:list", e),
    etahenLinkInventoryStatus: () => invoke("etahen-link:inventory:status"),
    listStorageInventory: e => invoke("storage:inventory:list", e || {}),
    labelStorageDevice: e => invoke("storage:inventory:label", e || {}),
    storageGameLocator: e => invoke("storage:locator:list", e || {}),
    guidedMoveList: e => invoke("guided-move:list", e || {}),
    guidedMoveCreate: e => invoke("guided-move:create", e || {}),
    guidedMoveCancel: e => invoke("guided-move:cancel", {
      id: e
    }),
    guidedMoveReconcile: e => invoke("guided-move:reconcile", {
      id: e
    }),
    gameMoveCapabilities: () => invoke("game-move:capabilities"),
    refreshStorageInventory: input=>invoke('storage:inventory:refresh',input||{}),
    storageVolumeHistory: input=>invoke('storage:inventory:history',input),
    storageReservations: input=>invoke('storage:reservations:list',input||{}),
    storageReservationRecoveryPlan: input=>invoke('storage:reservations:reconcile-plan',input),
    storageReservationRecover: input=>invoke('storage:reservations:reconcile',input),
    refreshInstallDestinations: input=>invoke('install:destinations:refresh',input||{}),
    ps5NativePackageVaultStatus: ()=>invoke('ps5-native-packages:vault-status'),
    installDestinations: e => invoke("install:destinations:list", e || {}),
    packageRecipesList: e => invoke("package-recipes:list", {
      titleId: e
    }),
    packageCatalog: () => invoke("package-catalog:list"),
    compatibilityHistory: input => invoke('compatibility:history', input),
    compatibilityDiff: input => invoke('compatibility:diff', input),
    compatibilityDecision: input => invoke('compatibility:decision', input),
    compatibilityGuidance: e => invoke("compatibility:guidance", e || {}),
    packageRecipeSave: e => invoke("package-recipes:save", e),
    ps4PackageBuilderStatus: () => invoke("ps4-packages:builder-status"),
    ps4PackageInspect: e => invoke("ps4-packages:inspect", e),
    ps4PackageCreate: e => invoke("ps4-packages:create", e),
    ps4PackageJobs: () => invoke("ps4-packages:list"),
    ps4PackageJob: e => invoke("ps4-packages:get", {
      id: e
    }),
    ps4PackageRun: e => invoke("ps4-packages:run", {
      id: e
    }),
    ps4PackageResume: e => invoke("ps4-packages:resume", {
      id: e
    }),
    ps4PackageRestorePlan: e => invoke("ps4-packages:restore-plan", e),
    ps4PackageRestore: e => invoke("ps4-packages:restore", e),
    ps4PackageRestoreVerify: e => invoke("ps4-packages:restore-verify", {
      titleId: e
    }),
    ps5CommunityReferences: () => invoke("ps5-community:references"),
    ps5CommunityCapabilities: e => invoke("ps5-community:capabilities", e || {}),
    ps5PkgManagerStatus: () => invoke("ps5-pkg-manager:status"),
    ps5NativePackageBuilderStatus: () => invoke("ps5-native-packages:builder-status"),
    ps5NativeFolderSources: (titleId, includeUnavailable = false) => invoke("ps5-native-packages:folder-sources", { titleId, includeUnavailable }),
    ps5NativeFolderPrepare: input => invoke("ps5-native-packages:folder-prepare", input),
    ps5NativeFolderStart: input => invoke("ps5-native-packages:folder-start", input),
    ps5NativeFolderConvert: input => invoke("ps5-native-packages:folder-convert", input),
    installRoute: input => invoke("install:route", input),
    ps5NativeFolderCancel: input => invoke("ps5-native-packages:folder-cancel", input),
    ps5NativeFolderOrganize: input => invoke("ps5-native-packages:folder-organize", input),
    ps5NativeFolderMakeBackport: input => invoke("ps5-native-packages:folder-make-backport", input),
    ps5NativeFolderBackportBuild: input => invoke("ps5-native-packages:folder-backport-build", input),
    ps5FakelibList: () => invoke("ps5-fakelib:list"),
    ps5FakelibImport: input => invoke("ps5-fakelib:import", input),
    ps5FakelibSelect: input => invoke("ps5-fakelib:select", input),
    ps5PackageOrganizationPlan: input => invoke("ps5-native-packages:organization-plan", input),
    ps5PackageOrganizationStatus: input => invoke("ps5-native-packages:organization-status", input),
    ps5PackageOrganizationLatest: input => invoke("ps5-native-packages:organization-latest", input),
    ps5PackageOrganizationApply: input => invoke("ps5-native-packages:organization-apply", input),
    ps5PackageOrganizationUndo: input => invoke("ps5-native-packages:organization-undo", input),
    ps5PackageCleanup: input => invoke("ps5-native-packages:cleanup", input),
    ps5NativePackageDownload: input => triggerDownload(invoke("ps5-native-packages:download", input)),
    ps5FpkgConsoleReadiness: () => invoke("ps5-fpkg:console-readiness"),
    ps5NativePackageImportFile: e => invoke("ps5-native-packages:import-package", e),
    ps5PackageComparison: e => invoke("ps5-native-packages:compare", e),
    ps5UpstreamControl: (e, t) => invoke(`ps5-native-packages:control-${e}`, t),
    ps5A8DistinctControl: (e, t) => invoke(`ps5-native-packages:a8-distinct-control-${e}`, t),
    ps5A10TransitionControl: (e, t) => invoke(`ps5-native-packages:a10-transition-control-${e}`, t),
    ps5LaunchReference: (e, t) => invoke(`ps5-native-packages:launch-reference-${e}`, t),
    ps5NativePackageCreate: e => invoke("ps5-native-packages:create", e),
    ps5NativePackageHistory: input => invoke('ps5-native-packages:history', input || {}),
    ps5NativePackageArchiveJob: input => invoke('ps5-native-packages:archive-job', input),
    ps5NativePackageCancelJob: id => invoke('ps5-native-packages:cancel-job', {id}),
    ps5NativePackageStateStatus: () => invoke('ps5-native-packages:state-status'),
    ps5NativePackageStateReload: () => invoke('ps5-native-packages:state-reload'),
    ps5NativePackageStateRecoveryPlan: () => invoke('ps5-native-packages:state-recovery-plan'),
    ps5NativePackageStateRecover: input => invoke('ps5-native-packages:state-recover', input),
    ps5NativePackageJobs: () => invoke("ps5-native-packages:list"),
    ps5NativePackageJob: e => invoke("ps5-native-packages:get", {
      id: e
    }),
    ps5NativePackageRun: e => invoke("ps5-native-packages:run", {
      id: e
    }),
    ps5NativePackageResume: e => invoke("ps5-native-packages:resume", {
      id: e
    }),
    ps5ConsoleStagingDiscover: e => invoke("ps5-console-staging:discover", {
      titleId: e
    }),
    ps5ConsoleStagingCreate: e => invoke("ps5-console-staging:create", e),
    ps5ConsoleStagingJobs: () => invoke("ps5-console-staging:list"),
    ps5ConsoleStagingJob: e => invoke("ps5-console-staging:get", {
      id: e
    }),
    ps5ConsoleStagingRun: e => invoke("ps5-console-staging:run", {
      id: e
    }),
    ps5ConsoleStagingResume: e => invoke("ps5-console-staging:resume", {
      id: e
    }),
    ps5NativePackageRestorePlan: e => invoke("ps5-native-packages:restore-plan", e),
    ps5NativePackageRestore: e => invoke("ps5-native-packages:restore", e),
    ps5NativePackageRestoreReconcile: operationId => invoke("ps5-native-packages:restore-reconcile",{operationId}),
    ps5NativePackageRestoreStatus: e => invoke("ps5-native-packages:restore-status", {
      operationId: e
    }),
    ps5NativePackageRestoreList: () => invoke("ps5-native-packages:restore-list"),
    ps5NativePackageRestoreCancel: (e, t) => invoke("ps5-native-packages:restore-cancel", {
      operationId: e,
      confirmation: t
    }),
    ps5NativePackageRestoreVerify: e => invoke("ps5-native-packages:restore-verify", "object" == typeof e ? e : {
      titleId: e
    }),
    ps5NativePackageRestoreLaunchPlan: e => invoke("ps5-native-packages:restore-launch-plan", {
      operationId: e
    }),
    ps5NativePackageRestoreLaunch: e => invoke("ps5-native-packages:restore-launch", e),
    ps5NativePackageRestoreLaunchStatus: e => invoke("ps5-native-packages:restore-launch-status", {
      operationId: e
    }),
    recordSemanticEvidence: e => invoke("library:evidence:override", e),
    listSemanticEvidence: e => invoke("library:evidence:list", e || {}),
    legacySemanticDiagnostics: () => invoke("library:legacy-diagnostics"),
    gameCatalogHealth: () => invoke("games:catalog-health"),
    updateGame: e => invoke("db:games:update", e),
    updateGameMetadata: (e, t) => invoke("games:metadata-override", {
      game_id: e,
      fields: t
    }),
    listBackups: e => invoke("db:backups:list", e),
    deleteBackup: (e, t) => invoke("db:backups:delete", {
      id: e,
      confirmation: t
    }),
    addBackup: (e, t) => invoke("db:backups:upsert", {
      game_id: e,
      backup_path: t
    }),
    getStats: () => invoke("db:stats"),
    dbQuery: e => invoke("db:query", {
      sql: e
    }),
    dbClear: e => invoke("db:clear", {
      confirmation: e
    }),
    dbClearSelective: (e, t) => invoke("db:clear-selective", {
      ...e,
      confirmation: t
    }),
    dbDeleteRows: (e, t, a) => invoke("db:delete-rows", {
      table: e,
      ids: t,
      confirmation: a
    }),
    dbClearHashes: e => invoke("db:clear-hashes", {
      confirmation: e
    }),
    exportSql: () => downloadFileName(invoke("db:export:sql")),
    exportCsv: e => downloadFileName(invoke("db:export:csv", {
      table: e
    })),
    scanBackups: () => invoke("local:scan-backups"),
    selectFolder: () => promptServerPath(translate("shim.serverFolder", "Server folder (e.g. /game-backups, /payloads or /import):"), "/game-backups"),
    selectPs5PackageFile: () => promptServerPath(translate("shim.ps5Package", "Server path to a finalized PS5 FIH .pkg:"), "/import/game.pkg"),
    openShell: e => (/^https?:\/\//i.test(String(e || "")) && window.open(e, "_blank", "noopener,noreferrer"), 
    Promise.resolve({
      ok: true
    })),
    prosperoFetch: e => invoke("prospero:fetch", {
      game_id: e
    }),
    prosperoFetchIcon: e => invoke("prospero:fetch-icon", {
      game_id: e
    }),
    prosperoRefreshAll: () => invoke("prospero:refresh-all"),
    backporksList: () => invoke("backporks:list"),
    backporksAdd: (e, t) => invoke("backporks:add", {
      name: e,
      path: t
    }),
    backporksAddRoot: e => invoke("backporks:add-root", {
      rootPath: e
    }),
    backporksRemove: (e, t) => invoke("backporks:remove", {
      id: e,
      confirmation: t
    }),
    backporksScan: e => invoke("backporks:scan", {
      id: e
    }),
    backporksScanAll: () => invoke("backporks:scan-all"),
    backporksGames: e => invoke("backporks:games", {
      folder: e
    }),
    backporksEntries: e => invoke("backporks:entries", {
      game_id: e
    }),
    backporksPork: (e, t, a) => invoke("backporks:pork", {
      game_id: e,
      folder_name: t,
      folder_path: a
    }),
    backporksCreateFolder: (e, t) => invoke("backporks:create-folder", {
      name: e,
      parentPath: t
    }),
    firmwareLabels: () => invoke("db:firmware:labels"),
    hashStatus: e => invoke("hash:status", {
      game_id: e
    }),
    hashCompute: (e, t) => invoke("hash:compute", {
      backup_path: e,
      game_id: t
    }),
    hashAdd: e => invoke("hash:add", e),
    hashExport: () => downloadFileName(invoke("hash:export")),
    hashBulk: e => invoke("hash:bulk", {
      source: e
    }),
    hashImportCommunity: async () => {
      const e = await stagedPickFile(".json,application/json");
      return e ? invoke("hash:import-community", {
        filename: e.name,
        stagedUpload: await stagedUploadFile(e)
      }) : null;
    },
    hashCommunityInfo: () => invoke("hash:community-info"),
    hashGameSummary: () => invoke("hash:game-summary"),
    savemgrPushPayload: e => invoke("savemgr:push-payload", e),
    savemgrStart: () => invoke("savemgr:start"),
    savemgrRequest: e => invoke("savemgr:request", {
      path: e
    }),
    savemgrUpload: (e, t) => invoke("savemgr:upload", {
      path: e,
      data: t
    }),
    savemgrDownload: (e, t) => triggerDownload(invoke("savemgr:download", {
      path: e,
      filename: t
    })),
    savemgrDecrypt: (e, t) => triggerDownload(invoke("savemgr:decrypt", {
      data: e,
      filename: t
    })),
    savemgrResign: (e, t, a) => triggerDownload(invoke("savemgr:resign", {
      data: e,
      aid: t,
      filename: a
    })),
    savemgrIcon: () => invoke("savemgr:icon"),
    savemgrDumpUsb: e => invoke("savemgr:dump-usb", {
      idx: e
    }),
    savemgrCreatePfs: e => invoke("savemgr:create-pfs", {
      size: e
    }),
    savemgrDownloadNew: (e, t) => triggerDownload(invoke("savemgr:download-new", {
      name: e,
      aid: t
    })),
    psnotifySend: (e, t) => invoke("psnotify:send", {
      message: e,
      subMessage: t
    }),
    psnotifyHistory: () => invoke("psnotify:history"),
    psnotifyTest: () => invoke("psnotify:test"),
    psnotifyPushPayload: () => invoke("psnotify:pushPayload"),
    y2jbCheck: () => invoke("y2jb:check"),
    y2jbApply: () => invoke("y2jb:apply"),
    y2jbDiscover: (e = false) => invoke("y2jb:discover", {
      refresh: e
    }),
    y2jbGenCatalog: () => invoke("y2jbgen:catalog"),
    y2jbGenSelectPayloads: () => pickFiles(".elf,.bin,.js,.jar"),
    y2jbGenBuild: e => triggerDownload(invoke("y2jbgen:build", e)),
    systemStateStatus: () => invoke("system-state:status"),
    systemStateDeploy: () => invoke("system-state:deploy"),
    systemStateCommand: e => invoke("system-state:command", e),
    bdjbGenSelectPayloads: () => pickFiles(".elf,.bin"),
    bdjbGenBuild: e => triggerDownload(invoke("bdjbgen:build", e)),
    transferState: () => invoke("transfer:state"),
    activityList: () => invoke("activity:list"),
    activityClearHistory: () => invoke("activity:clear-history"),
    transferPause: () => invoke("transfer:pause"),
    transferResume: () => invoke("transfer:resume"),
    transferCancel: e => invoke("transfer:cancel", {
      id: e
    }),
    transferClearDone: () => invoke("transfer:clear-done"),
    transferSetConcurrent: e => invoke("transfer:set-concurrent", {
      n: e
    }),
    transferRetry: e => invoke("transfer:retry", {
      id: e
    }),
    transferSetPolicy: e => invoke("transfer:set-policy", e),
    payloadSourcesList: () => invoke("payload:sources:list"),
    payloadSourcesAdd: (e, t) => invoke("payload:sources:add", {
      name: e,
      url: t
    }),
    payloadSourcesRemove: (e, t) => invoke("payload:sources:remove", {
      id: e,
      confirmation: t
    }),
    payloadSourcesToggle: e => invoke("payload:sources:toggle", {
      id: e
    }),
    payloadCheckUpdates: e => invoke("payload:check-updates", null != e ? {
      id: e
    } : {}),
    payloadCatalog: () => invoke("payload:catalog"),
    payloadUpdateDownloaded: () => invoke("payload:update-downloaded"),
    payloadDownload: e => invoke("payload:download", e),
    payloadImport: async () => {
      const file = await stagedPickFile(".elf");
      if (!file) return { canceled: true };
      if (file.size > 32 * 1024 * 1024) throw new Error(translate("payload.import.tooLarge", "Select an ELF payload up to 32 MiB."));
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const expectedSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      return invoke("payload:import-local", { filename: file.name, expectedSha256, stagedUpload: await stagedUploadFile(file) });
    },
    payloadListLocal: () => invoke("payload:list-local"),
    payloadListRemote: () => invoke("payload:list-remote"),
    payloadPush: e => invoke("payload:push", e),
    payloadDeleteRemote: (e, t) => invoke("payload:delete-remote", {
      filename: e,
      confirmation: t
    }),
    payloadDeleteLocal: e => invoke("payload:delete-local", e),
    ps5ServiceMatrix: () => invoke("system:service-matrix"),
    consoleReadiness: (feature, options = {}) => invoke("console:readiness", { feature, ...options }),
    cheatsStats: () => invoke("cheats:stats"),
    cheatsForGame: e => invoke("cheats:for-game", {
      cusa_id: e
    }),
    cheatsSearch: e => invoke("cheats:search", {
      query: e
    }),
    cheatsAll: () => invoke("cheats:all"),
    cheatsFetchIndex: () => invoke("cheats:fetch-index"),
    cheatsDownloadAll: () => invoke("cheats:download-all"),
    cheatsCancel: () => invoke("cheats:cancel"),
    cheatsUnmatched: () => invoke("cheats:unmatched"),
    cheatsAssign: (e, t) => invoke("cheats:assign", {
      filename: e,
      cusaId: t
    }),
    cheatsFtpInstall: e => invoke("cheats:ftp-install", {
      remotePath: e
    }),
    mediaCatalog: () => invoke("media:catalog"),
    mediaScan: e => invoke("media:scan", e || {}),
    mediaScanCancel: () => invoke("media:scan:cancel"),
    mediaDownload: e => invoke("media:download", e),
    mediaFetchThumb: e => invoke("media:fetch-thumb", {
      remotePath: e
    }),
    mediaGetCachePath: e => invoke("media:get-cache-path", {
      remotePath: e
    }),
    mediaFetchVideoPreview: e => invoke("media:fetch-video-preview", {
      remotePath: e
    }),
    mediaOpen: async e => {
      const t = await invoke("media:open", {
        remotePath: e
      });
      return t?.url && window.open(t.url, "_blank", "noopener,noreferrer"), t;
    },
    mediaDiscordSend: e => invoke("media:discord-send", e),
    mediaFetchClipThumbs: e => invoke("media:batch-clip-thumbs", e),
    mediaLoadClipThumbs: () => invoke("media:clip-thumbs:load"),
    mediaCacheStatus: () => invoke("media:cache:status"),
    mediaCachePin: (e, t) => invoke("media:cache:pin", {
      id: e,
      pinned: t
    }),
    mediaCacheClear: e => invoke("media:cache:clear", e || {}),
    mediaCacheRetention: e => invoke("media:cache:retention", e || {}),
    mediaImportsList: (e = "") => api("/api/media/imports" + (e ? `?titleId=${encodeURIComponent(e)}` : "")).then(e => e.result),
    mediaImportFinalize: e => api("/api/media/imports/finalize", {
      method: "POST",
      body: e
    }).then(e => e.result),
    mediaImportPreferred: (e, t) => api("/api/media/imports/preferred", {
      method: "POST",
      body: {
        titleId: e,
        assetId: t
      }
    }).then(e => e.result),
    autoloaderList: () => invoke("autoloader:list"),
    autoloaderRead: () => invoke("autoloader:read"),
    autoloaderSave: (e, t) => invoke("autoloader:save", {
      content: e,
      expected: t
    }),
    autoloaderSaveLocal: e => invoke("autoloader:save-local", e),
    payloadManagerAutoloadRepairPlan: () => invoke("payload-manager:autoload-repair-plan"),
    payloadManagerAutoloadRepairApply: e => invoke("payload-manager:autoload-repair-apply", e),
    payloadManagerVerifiedStart: e => invoke("payload-manager:verified-start", e),
    payloadManagerAutoloadRollbackPlan: () => invoke("payload-manager:autoload-repair-rollback-plan"),
    payloadManagerAutoloadRollbackApply: e => invoke("payload-manager:autoload-repair-rollback", e),
    etaHenAutoloadPersistencePlan: () => invoke("etahen:autoload-persistence-plan"),
    etaHenAutoloadPersistenceApply: e => invoke("etahen:autoload-persistence-apply", e),
    etaHenDirectStart: e => invoke("etahen:direct-start", e),
    etaHenAutoloadPersistenceRollbackPlan: () => invoke("etahen:autoload-persistence-rollback-plan"),
    etaHenAutoloadPersistenceRollback: e => invoke("etahen:autoload-persistence-rollback", e),
    snapshotTake: e => invoke("snapshot:autoloader:take", {
      label: e
    }),
    snapshotList: () => invoke("snapshot:autoloader:list"),
    snapshotRestore: (e, t) => invoke("snapshot:autoloader:restore", {
      id: e,
      confirmation: t
    }),
    snapshotDelete: (e, t) => invoke("snapshot:autoloader:delete", {
      id: e,
      confirmation: t
    }),
    snapshotExport: e => triggerDownload(invoke("snapshot:autoloader:export", {
      id: e
    })),
    snapshotImport: async e => {
      const t = await stagedPickFile(".porksnap,.zip,application/zip");
      return t ? invoke("snapshot:autoloader:import", {
        filename: t.name,
        label: e?.label || "",
        stagedUpload: await stagedUploadFile(t)
      }) : {
        canceled: true
      };
    },
    langList: () => invoke("lang:list"),
    langLoad: e => invoke("lang:load", e),
    langExportBase: () => downloadFileName(invoke("lang:export-base")),
    langImport: async () => {
      const e = await pickFile(".json,application/json");
      return e ? invoke("lang:import", e) : {
        canceled: true
      };
    },
    payloadTcpSend: e => invoke("payload:tcp-send", e),
    pldmgrProbe: () => invoke("pldmgr:probe"),
    pldmgrObservability: () => invoke("pldmgr:observability"),
    pldmgrLaunchPreflight: e => invoke("pldmgr:launch-preflight", {
      path: e
    }),
    pldmgrEmbedUrl: () => invoke("pldmgr:embed-url"),
    pldmgrRequest: e => invoke("pldmgr:request", {
      route: e
    }),
    pldmgrLaunch: (e, t = false, a = "") => invoke("pldmgr:launch", {
      path: e,
      confirmConflict: t,
      confirmation: a
    }),
    xavatarUploadToPs5: (e, t) => invoke("xavatar:upload-to-ps5", {
      buffer: e,
      filename: t
    }),
    xavatarSaveFile: (e, t) => triggerDownload(invoke("xavatar:save-file", {
      buffer: e,
      filename: t
    })),
    xavatarConvertCanvas: (e, t, a, o) => invoke("xavatar:convert-rgba", {
      rgba: e,
      width: t,
      height: a,
      filename: o
    }),
    xavatarExtractPng: e => invoke("xavatar:extract-png", {
      buffer: e
    }),
    xavatarCompanion: () => invoke("xavatar:companion"),
    xavatarInstallCompanion: (e = "") => invoke("xavatar:install-companion", {
      confirmation: e
    }),
    ps5ProfileInspect: () => invoke("ps5-profile:inspect"),
    ps5ProfileRuntimeStatus: () => invoke("ps5-profile:runtime-status"),
    ps5ProfileRuntimePreflight: () => invoke("ps5-profile:runtime-preflight"),
    ps5ProfileBootInspect: input => invoke("ps5-profile:boot-inspect", input),
    ps5ProfileStartPayload: e => invoke("ps5-profile:start-payload", e),
    ps5P15A10: (e, t) => invoke(`ps5-p15-a10:${e}`, t),
    ps5P15R2Status: () => invoke("ps5-p15-r2:status"),
    ps5P15R2Preflight: () => invoke("ps5-p15-r2:preflight"),
    ps5P15R2Qualify: () => invoke("ps5-p15-r2:qualify"),
    ps5ProfileCurrentAvatar: e => invoke("ps5-profile:current-avatar", e),
    ps5ProfileListOperations: () => invoke("ps5-profile:list-operations"),
    ps5ProfilePrepareRename: e => invoke("ps5-profile:prepare-rename", e),
    ps5ProfilePrepareAvatar: e => invoke("ps5-profile:prepare-avatar", e),
    ps5ProfileApply: e => invoke("ps5-profile:apply", e),
    ps5ProfileRollback: e => invoke("ps5-profile:rollback", e),
    convToolInfo: () => invoke("conv:tool-info"),
    convExfatToolInfo: () => invoke("conv:exfat-tool-info"),
    convToolPick: () => Promise.resolve(null),
    convExfatToolPick: () => Promise.resolve(null),
    convPickOutputDir: async () => {
      const e = await promptServerPath(translate("shim.convOutput", "Conversion output folder:"), "/export");
      return e && await invoke("settings:set", {
        convOutputDir: e
      }), e;
    },
    convPickTempDir: async () => {
      const e = await promptServerPath(translate("shim.tempFolder", "Temporary server folder:"), "/data/tmp");
      return e && await invoke("settings:set", {
        convTempDir: e
      }), e;
    },
    convQueueAdd: e => invoke("conv:queue:add", e),
    convQueueList: () => invoke("conv:queue:list"),
    convQueueIsPaused: () => invoke("conv:queue:is-paused"),
    convQueueStart: () => invoke("conv:queue:start"),
    convQueueCancel: e => invoke("conv:queue:cancel", {
      id: e
    }),
    convQueueClearDone: () => invoke("conv:queue:clear-done"),
    convQueueRetry: e => invoke("conv:queue:retry", {
      id: e
    }),
    convQueueCleanupTemp: () => invoke("conv:queue:cleanup-temp"),
    garlicStart: () => invoke("garlic:start"),
    eaVersion: () => invoke("ea:version"),
    eaStart: () => invoke("ea:start"),
    eaEmbedUrl: () => invoke("ea:embed-url"),
    eaList: e => invoke("ea:list", {
      path: e
    }),
    eaStat: e => invoke("ea:stat", {
      path: e
    }),
    eaUsb: () => invoke("ea:usb"),
    eaMkdir: e => invoke("ea:mkdir", {
      path: e
    }),
    eaRename: (e, t) => invoke("ea:rename", {
      src: e,
      dst: t
    }),
    eaDelete: (e, t) => invoke("ea:delete", {
      path: e,
      recursive: t,
      confirmation: "VERWIJDER"
    }),
    eaCopy: (e, t) => invoke("ea:copy", {
      src: e,
      dst: t
    }),
    eaMove: (e, t) => invoke("ea:move", {
      src: e,
      dst: t
    }),
    eaJobStatus: () => invoke("ea:job-status"),
    eaJobCancel: () => invoke("ea:job-cancel"),
    eaLaunch: (e, t, a) => invoke("ea:launch", {
      path: e,
      args: t,
      daemon: a
    }),
    eaDownload: (e, t) => triggerDownload(invoke("ea:download", {
      path: e,
      filename: t
    })),
    eaUpload: async (e, t) => {
      const a = await stagedPickFile();
      if (!a) return null;
      return invoke("ea:upload", {
        remotePath: String(t || "/data/").endsWith("/") ? `${t || "/data/"}${a.name}` : String(t),
        filename: a.name,
        stagedUpload: await stagedUploadFile(a)
      });
    },
    pfsFoldersList: () => invoke("pfsripper:folders:list"),
    pfsFoldersAdd: async () => {
      const e = await promptServerPath(translate("shim.pfsFolder", "PFS library folder:"), "/import");
      return e ? invoke("pfsripper:folders:add", {
        folder: e
      }) : null;
    },
    pfsFoldersRemove: e => invoke("pfsripper:folders:remove", {
      folder: e
    }),
    pfsScan: () => invoke("pfsripper:scan"),
    pfsExportCopy: e => invoke("pfsripper:export-copy", {
      path: e
    }),
    pfsExportFtp: (e, t) => invoke("pfsripper:export-ftp", {
      path: e,
      remoteDir: t
    }),
    pfsReveal: e => invoke("pfsripper:reveal", {
      path: e
    }),
    operationsStatus: () => invoke("operations:status"),
    operationsRuns: e => invoke("operations:runs", {
      limit: e
    }),
    operationsConfigureTask: (e, t) => invoke("operations:task:configure", {
      taskId: e,
      ...t
    }),
    operationsRunTask: e => invoke("operations:task:run", {
      taskId: e
    }),
    backupReplicationStatus: () => invoke("backup-replication:status"),
    backupReplicationRun: e => invoke("backup-replication:run", e || {}),
    backupReplicationVerify: e => invoke("backup-replication:verify", {
      id: e
    }),
    backupReplicationRestoreDrill: e => invoke("backup-replication:restore-drill", {
      id: e
    }),
    backupReplicationRetention: () => invoke("backup-replication:retention-preview"),
    backupReplicationRetentionSave: e => invoke("backup-replication:retention-configure", e),
    monitoringSnapshot: () => invoke("monitoring:snapshot"),
    monitoringTokenStatus: () => invoke("monitoring:token-status"),
    monitoringTokenRotate: () => invoke("monitoring:token-rotate"),
    commandCatalog: () => api("/api/commands/catalog"),
    authSessions: () => api("/api/auth/sessions"),
    authSessionRevoke: e => api("/api/auth/sessions/revoke", {
      method: "POST",
      body: {
        id: e
      }
    }),
    authPasswordChange: (e, t) => api("/api/auth/password", {
      method: "POST",
      body: {
        currentPassword: e,
        newPassword: t
      }
    }),
    importUploadCreate: e => api("/api/import/uploads", {
      method: "POST",
      body: {
        files: e
      }
    }).then(e => e.result),
    importUploadList: () => api("/api/import/uploads").then(e => e.result),
    importUploadGet: e => api(`/api/import/uploads/${encodeURIComponent(e)}`).then(e => e.result),
    importUploadCancel: e => api(`/api/import/uploads/${encodeURIComponent(e)}`, {
      method: "DELETE"
    }).then(e => e.result),
    importUploadChunk: (a, o, s, r, i) => async function(a, o, s, r, i) {
      await authReady;
      const n = await fetch(`/api/import/uploads/${encodeURIComponent(a)}/files/${encodeURIComponent(o)}`, {
        method: "PUT",
        credentials: "same-origin",
        body: r,
        headers: {
          "X-CSRF-Token": csrfToken,
          "Upload-Offset": String(s),
          "X-Chunk-SHA256": i,
          "Content-Type": "application/octet-stream"
        }
      });
      if (401 === n.status) throw location.replace("/server-login.html"), new Error("Authentication required");
      const p = await n.json();
      if (!n.ok || false === p.ok) throw new Error(p.error || `HTTP ${n.status}`);
      return {
        ...p.result,
        uploadOffset: Number(n.headers.get("upload-offset") || s)
      };
    }(a, o, s, r, i),
    importJobCreate: (e, expandArchives = false) => api("/api/import/jobs", {
      method: "POST",
      body: {
        uploadSessionId: e, expandArchives
      }
    }).then(e => e.result),
    importJobList: () => api("/api/import/jobs").then(e => e.result),
    importJobGet: e => api(`/api/import/jobs/${encodeURIComponent(e)}`).then(e => e.result),
    importClassify: e => api(`/api/import/jobs/${encodeURIComponent(e)}/classification`, {
      method: "POST",
      body: {}
    }).then(e => e.result),
    importClassificationGet: e => api(`/api/import/jobs/${encodeURIComponent(e)}/classification`).then(e => e.result),
    importManifestPreview: (e, t) => api(`/api/import/jobs/${encodeURIComponent(e)}/manifest/preview`, {
      method: "POST",
      body: t
    }).then(e => e.result),
    importManifestCreate: (e, t) => api(`/api/import/jobs/${encodeURIComponent(e)}/manifest`, {
      method: "POST",
      body: t
    }).then(e => e.result),
    importDestinations: () => api("/api/import/destinations").then(e => e.result),
    importPs5: e => api(`/api/import/jobs/${encodeURIComponent(e)}/register-ps5-package`, { method: "POST", body: {} }).then(e => e.result),
    importJobValidate: e => api(`/api/import/jobs/${encodeURIComponent(e)}/validate`, {
      method: "POST",
      body: {
        inspectionPassed: true,
        userValidated: true
      }
    }).then(e => e.result),
    importJobFinalize: (e, t) => api(`/api/import/jobs/${encodeURIComponent(e)}/finalize`, {
      method: "POST",
      body: t
    }).then(e => e.result),
    recoveryList: () => invoke("recovery:list"),
    recoveryCreate: e => invoke("recovery:create", e || {}),
    recoveryVerify: e => invoke("recovery:verify", {
      id: e
    }),
    recoveryImport: async () => {
      const e = await promptServerPath(translate("shim.recoveryZip", "Recovery ZIP on the server:"), "/import/chimera-recovery.zip");
      return e ? invoke("recovery:import", {
        path: e
      }) : null;
    },
    recoveryExport: e => triggerDownload(invoke("recovery:export", {
      id: e
    })),
    recoveryRestore: (e, t, o = {}) => invoke("recovery:restore", {
      id: e,
      restoreRemote: t,
      ...o,
      confirmation: "HERSTEL"
    }),
    recoveryRestorePreview: e => invoke("recovery:restore-preview", {
      id: e
    }),
    recoveryDelete: e => invoke("recovery:delete", {
      id: e,
      confirmation: "VERWIJDER"
    }),
    storageAudit: () => invoke("storage:audit"),
    storageStatus: () => invoke("storage:status"),
    compatibilityGet: () => invoke("compatibility:get"),
    compatibilitySet: e => invoke("compatibility:set", e),
    shadowMountStatus: e => invoke("shadowmount:status", e),
    shadowMountProposal: () => invoke("shadowmount:proposal"),
    shadowMountPreflight: e => invoke("shadowmount:preflight", {
      config: e
    }),
    shadowMountSave: e => invoke("shadowmount:save", e),
    shadowMountLogs: () => invoke("shadowmount:logs"),
    packagesStatus: () => invoke("packages:status"),
    packagesList: () => invoke("packages:list"),
    packagesProgress: () => invoke("packages:progress"),
    packagesInstallUrl: e => invoke("packages:install-url", {
      url: e
    }),
    gameUpdatesCatalog: () => invoke("game-updates:catalog"),
    gameUpdatesInspect: (e, t = "") => invoke("game-updates:manifest:inspect", {
      url: e,
      gameId: t
    }),
    gameUpdatesAutoInspect: (e, t = false) => invoke("game-updates:manifest:auto-inspect", {
      gameId: e,
      refresh: t
    }),
    gameUpdatesDiscover: (e, t = false) => invoke("game-updates:manifest:discover", {
      gameId: e,
      refresh: t
    }),
    gameUpdatesRefreshAll: () => invoke("game-updates:manifest:refresh-all", {}),
    gameUpdatesDownload: e => invoke("game-updates:download", {
      token: e
    }),
    gameUpdatesJobs: () => invoke("game-updates:jobs"),
    gameUpdatesCancel: e => invoke("game-updates:cancel", {
      id: e
    }),
    gameUpdatesStage: e => invoke("game-updates:stage", {
      id: e
    }),
    gameUpdatesHttpsHandoff: e => invoke("game-updates:https-handoff", {
      id: e
    }),
    gameUpdatesDelete: e => invoke("game-updates:delete", {
      id: e,
      confirmation: "VERWIJDER"
    }),
    diagnosticsSummary: () => invoke("diagnostics:summary"),
    diagnosticsLogs: e => invoke("diagnostics:logs", {
      limit: e
    }),
    diagnosticsExport: () => triggerDownload(invoke("diagnostics:export")),
    bugReportPreview: () => invoke("diagnostics:bug-report-preview"),
    auditQuery: e => invoke("audit:query", e || {}),
    auditHealth: () => invoke("audit:health"),
    auditExport: e => triggerDownload(invoke("audit:export", e || {})),
    klogStatus: () => invoke("klog:status"),
    klogStart: e => invoke("klog:start", e || {}),
    klogStop: () => invoke("klog:stop"),
    klogQuery: e => invoke("klog:query", e || {}),
    klogExport: e => triggerDownload(invoke("klog:export", e || {})),
    ecosystemOverview: ecosystemRead("overview"),
    ecosystemServices: ecosystemRead("services"),
    ecosystemComponents: ecosystemRead("components:list"),
    ecosystemRefreshComponents: (e = false) => invoke("ecosystem:components:refresh", e && typeof e === 'object' ? e : { force: e }),
    ecosystemInventory: ecosystemRead("inventory"),
    trophyActiveCatalogStatus: () => invoke("trophy:active-catalog:status"),
    trophyActiveCatalog: () => invoke("trophy:active-catalog"),
    trophyInstalledCatalogStatus: () => invoke("trophy:installed-catalog:status"),
    trophyInstalledTitles: () => invoke("trophy:installed-titles"),
    trophyPs4Presence: () => invoke("trophy:ps4-presence"),
    trophyPs5CatalogStatus: () => invoke("trophy:ps5-catalog:status"),
    trophyPs5CatalogKept: () => invoke("trophy:ps5-catalog:kept"),
    trophyPs5Catalog: e => invoke("trophy:ps5-catalog", e),
    trophyPs5UnlockStatus: () => invoke("trophy:ps5-unlock:status"),
    trophyPs5UnlockOne: e => invoke("trophy:ps5-unlock-one", e),
    trophyPs5Operations: e => invoke("trophy:ps5-operations", e || {}),
    trophyPs5Restore: e => invoke("trophy:ps5-restore", e),
    trophyPs5Settle: () => invoke("trophy:ps5-settle"),
    trophyPs5CopyHistory: e => invoke("trophy:ps5-copy-history", e),
    trophyPs5SetCandidates: () => invoke("trophy:ps5-set:candidates"),
    trophyPs5SetPlace: e => invoke("trophy:ps5-set:place", e),
    trophyPs5SetRemove: e => invoke("trophy:ps5-set:remove", e),
    trophyPs5SetOperations: e => invoke("trophy:ps5-set:operations", e || {}),
    trophyPs5QualificationStatus: () => invoke("trophy:ps5-qualification:status"),
    trophyPs5SetupInspect: () => invoke("trophy:ps5-setup:inspect"),
    trophyPs5SetupPin: e => invoke("trophy:ps5-setup:pin", e),
    trophyPs5QualificationArm: e => invoke("trophy:ps5-qualification:arm", e),
    trophyPs5QualificationDisarm: () => invoke("trophy:ps5-qualification:disarm"),
    trophyPs5QualificationRecord: e => invoke("trophy:ps5-qualification:record", e),
    trophyInstalledCatalog: () => invoke("trophy:installed-catalog"),
    trophyNativeCatalogList: e => invoke("trophy:native-catalog:list", e),
    trophyNativeCatalogGet: e => invoke("trophy:native-catalog:get", e),
    trophyNativeCatalogImport: e => api("/api/trophies/native-catalog/import", {
      method: "POST",
      body: e
    }).then(e => e.result),
    trophyImportedCatalog: () => invoke("trophy:imported-catalog:list"),
    trophyImportDefinition: e => invoke("trophy:imported-catalog:import", {
      package: e
    }),
    trophyUnlockCapabilities: () => invoke("trophy:unlock-capabilities"),
    trophyUnlockOne: e => invoke("trophy:unlock-one", e),
    trophyHistoryImportStatus: () => invoke("trophy:history-import:status"),
    trophyHistoryAuthenticate: e => invoke("trophy:history-import:authenticate", e),
    trophyHistoryRevoke: () => invoke("trophy:history-import:revoke"),
    trophyHistoryPreview: e => invoke("trophy:history-import:preview", e),
    trophyHistoryApply: e => invoke("trophy:history-import:apply", e),
    trophyHistorySnapshots: e => invoke("trophy:history-import:snapshots", e || {}),
    trophyHistoryLibrary: e => invoke("trophy:history-import:library", e || {}),
    trophyHistorySnapshot: e => invoke("trophy:history-import:snapshot", e),
    trophyProgressionStatus: () => invoke("trophy:progression:status"),
    trophyProgressionCatalogs: () => invoke("trophy:progression:catalogs"),
    trophyProgressionCreate: e => invoke("trophy:progression:create", e),
    trophyProgressionPlans: e => invoke("trophy:progression:plans", e || {}),
    trophyProgressionPlan: e => invoke("trophy:progression:plan", e),
    ecosystemCapabilityGraph: ecosystemRead("capability-graph"),
    communityReleaseMatrix: () => invoke("community:release-matrix"),
    communityRuntimeProviders: () => invoke("community:runtime-providers"),
    packageInstallerPlan: e => invoke("packages:installer-router:plan", e || {}),
    ps5AppDumperInventory: () => invoke("ps5:app-dumper:inventory"),
    ps5AppDumperShowCode: () => invoke("ps5:app-dumper:show-code"),
    ps5AppDumperPair: e => invoke("ps5:app-dumper:pair", e),
    ps5AppDumperExecute: e => invoke("ps5:app-dumper:execute", e),
    hearBridgeStatus: () => invoke("hearbridge:status"),
    hearBridgeDevices: () => invoke("hearbridge:devices"),
    hearBridgeControl: e => invoke("hearbridge:control", e),
    patchDlStatus: () => invoke("patchdl:status"),
    patchDlStart: e => invoke("patchdl:start", e),
    patchDlAutostartPlan: e => invoke("patchdl:autostart-plan", e),
    patchDlAutostart: e => invoke("patchdl:autostart", e),
    patchDlTitles: () => invoke("patchdl:titles"),
    patchDlUpdatePlan: e => invoke("patchdl:update-plan", e),
    patchDlUpdate: e => invoke("patchdl:update", e),
    patchDlControl: e => invoke("patchdl:control", e),
    patchDlRescan: e => invoke("patchdl:rescan", e),
    ps5AppDumperStatus: () => invoke("ps5:app-dumper:status"),
    ps5AppDumperPlan: e => invoke("ps5:app-dumper:plan", e || {}),
    platformAccountCapabilities: () => invoke("platform:account-capabilities"),
    platformFileProviders: () => invoke("platform:file-providers"),
    platformSaveProvider: () => invoke("platform:save-provider"),
    storageTopology: () => invoke("storage:topology"),
    platformBindings: () => invoke("platform:bindings:list"),
    platformBindingsRefresh: () => invoke("platform:bindings:refresh"),
    platformBindingReview: e => invoke("platform:bindings:review", e),
    unifiedAutoloaderList: () => invoke("platform:autoloader:list"),
    unifiedAutoloaderSave: e => invoke("platform:autoloader:save", e),
    unifiedAutoloaderRemove: e => invoke("platform:autoloader:remove", e),
    unifiedAutoloaderPreview: e => invoke("platform:autoloader:preview", e),
    unifiedAutoloaderRecovery: e => invoke("platform:autoloader:recovery", e),
    platformWebsrvDiscover: () => invoke("platform:websrv:discover"),
    remotePlayIntelligence: () => invoke("platform:remote-play:intelligence"),
    shadps4Roots: () => invoke("platform:shadps4:roots"),
    shadps4Select: e => invoke("platform:shadps4:select", e),
    shadps4Scan: () => invoke("platform:shadps4:scan"),
    shadps4Cached: () => invoke("platform:shadps4:cached"),
    shadps4LaunchRoots: () => invoke("platform:shadps4:launch-roots"),
    shadps4LaunchConfigure: e => invoke("platform:shadps4:launch-configure", e),
    shadps4LaunchProbe: () => invoke("platform:shadps4:launch-probe"),
    shadps4LaunchPlan: e => invoke("platform:shadps4:launch-plan", e),
    shadps4Launch: e => invoke("platform:shadps4:launch", e),
    platformArtifactRoots: () => invoke("platform:artifacts:roots"),
    platformArtifacts: () => invoke("platform:artifacts:list"),
    platformArtifactInspect: e => invoke("platform:artifacts:inspect", e),
    platformArtifactReview: e => invoke("platform:artifacts:review", e),
    platformAutoloaderStage: e => invoke("platform:artifacts:stage-autoloader", e),
    platformOperationTypes: () => invoke("platform:operations:types"),
    platformOperationStart: e => invoke("platform:operations:start", e),
    platformOperations: () => invoke("platform:operations:list"),
    platformOperation: e => invoke("platform:operations:get", e),
    platformContracts: () => invoke("platform:contracts"),
    platformNotifications: () => invoke("platform:notifications"),
    platformSearch: e => invoke("platform:search", e),
    ecosystemConsolePayloads: ecosystemRead("console-payloads"),
    ecosystemPayloadWatchdog: ecosystemRead("payload-runtime:watchdog"),
    ecosystemPayloadUpdates: ecosystemRead("payload-runtime:updates"),
    ecosystemPayloadRefresh: ecosystemRead("payload-runtime:refresh"),
    ecosystemPayloadInstall: ecosystemWrite("payload-runtime:install"),
    ecosystemPayloadRecoveryCapture: ecosystemWrite("payload-runtime:recovery-capture"),
    ecosystemPayloadRecoveryPlan: ecosystemWrite("payload-runtime:recovery-plan"),
    ecosystemPayloadRecoveryRestore: e => invoke("ecosystem:payload-runtime:recovery-restore", { ...e, confirmation: "RESTORE PAYLOAD BACKUP" }),
    chimeraBeaconStatus: () => invoke("chimera-beacon:status"),
    chimeraBeaconArtifact: () => invoke("chimera-beacon:artifact"),
    chimeraSentinelPair: e => invoke("chimera-sentinel:pair", e),
    ecosystemUpdatePlan: e => invoke("ecosystem:updates:plan", {
      selected: e
    }),
    ecosystemUpdatesRefresh: ecosystemRead("updates:refresh"),
    ecosystemUpdatePrepare: ecosystemWrite("updates:prepare"),
    ecosystemTrackVersion: (e, t) => invoke("ecosystem:updates:track-version", {
      id: e,
      version: t
    }),
    ecosystemFollowAutomatic: e => invoke("ecosystem:updates:follow-automatic", {
      id: e
    }),
    sessionExpertStatus: async () => {
      const status = await api('/api/auth/status');
      return { enabled: status.expertMode === true, expiresAt: status.expertModeExpiresAt || null };
    },
    sessionExpertMode: (e, t, r = false) => invoke("session:expert-mode", {
      enabled: e,
      confirmation: t,
      remember: r === true
    }),
    ecosystemSupplyPolicy: ecosystemRead("supply-chain:policy"),
    ecosystemSupplyPolicySave: ecosystemWrite("supply-chain:policy-save"),
    ecosystemSupplyAudit: ecosystemRead("supply-chain:audit"),
    ecosystemHealthLatest: ecosystemRead("health:latest"),
    ecosystemHealthRun: (e = false) => invoke("ecosystem:health:run", {
      notify: e
    }),
    ecosystemHealthHistory: (e = 30) => invoke("ecosystem:health:history", {
      limit: e
    }),
    ecosystemHealthAcknowledge: e => invoke("ecosystem:health:acknowledge", {
      id: e
    }),
    ecosystemHealthOptions: e => invoke("ecosystem:health:options", {
      notificationsEnabled: e
    }),
    ecosystemActivity: (e = 100) => invoke("ecosystem:activity", {
      limit: e
    }),
    ecosystemWebsrvDiscover: ecosystemRead("websrv:discover"),
    ecosystemWebsrvFiles: (e = "/") => invoke("ecosystem:websrv:files", {
      remotePath: e
    }),
    ecosystemWebsrvDownload: e => triggerDownload(invoke("ecosystem:websrv:download", {
      remotePath: e
    })),
    ecosystemWebsrvSmb: (e, t = "") => invoke("ecosystem:websrv:smb", {
      sourceId: e,
      smbPath: t
    }),
    ecosystemWebsrvSmbDownload: (e, t) => triggerDownload(invoke("ecosystem:websrv:smb-download", {
      sourceId: e,
      smbPath: t
    })),
    ecosystemLiveSession: ecosystemRead("live-session"),
    remotePlayStatus: () => invoke("remote-play:status"),
    remotePlayCompanion: () => invoke("remote-play:companion"),
    remotePlayProfileExport: () => triggerDownload(invoke("remote-play:profile-export")),
    remotePlaySave: e => invoke("remote-play:profile-save", e),
    remotePlayDiscover: () => invoke("remote-play:discover"),
    remotePlayWake: targetId => invoke("remote-play:wake", {
      targetId,
      confirmation: "WEK PS5"
    }),
    remotePlayStart: e => invoke("remote-play:start", {
      ...e,
      confirmation: "START REMOTE PLAY"
    }),
    remotePlayWorkerPackage: e => triggerDownload(invoke("remote-play:worker-package", e)),
    remotePlayWorkerAction: e => invoke("remote-play:worker-action", e),
    remotePlayWorkerRemove: e => invoke("remote-play:worker-remove", {
      workerId: e,
      confirmation: "VERWIJDER"
    }),
    ecosystemEtaHenGet: ecosystemRead("etahen:get"),
    ecosystemEtaHenPreview: ecosystemWrite("etahen:preview"),
    ecosystemEtaHenApply: (e, t = "") => invoke("ecosystem:etahen:apply", {
      ...e,
      confirmation: t
    }),
    ecosystemEtaHenHistory: ecosystemRead("etahen:history"),
    ecosystemEtaHenRestore: e => invoke("ecosystem:etahen:restore", {
      id: e,
      confirmation: "HERSTEL"
    }),
    ecosystemReleaseChannel: ecosystemWrite("components:channel"),
    ecosystemNativeCatalog: ecosystemRead("native-bundles:list"),
    ecosystemNativePlan: ecosystemWrite("native-bundles:plan"),
    ecosystemNativeStage: ecosystemWrite("native-bundles:stage"),
    ecosystemNativeDownload: e => triggerDownload(invoke("ecosystem:native-bundles:download", e)),
    nativeCmd: (e, t) => invoke(e, t),
    ecosystemShadowMountInventory: ecosystemRead("shadowmount:inventory"),
    ecosystemShadowMountRefresh: ecosystemRead("shadowmount:refresh"),
    ecosystemShadowMountSources: ecosystemRead("shadowmount:sources"),
    ecosystemShadowMountRegisterPlan: ecosystemWrite("shadowmount:register-plan"),
    ecosystemShadowMountRegister: ecosystemWrite("shadowmount:register"),
    ecosystemShadowMountUnregister: ecosystemWrite("shadowmount:unregister"),
    ecosystemShadowMountLaunchEvidence: ecosystemWrite("shadowmount:launch-evidence"),
    ecosystemProsperoStatus: ecosystemRead("prosperoeden:status"),
    ecosystemProsperoVolumes: ecosystemRead("prosperoeden:volumes"),
    ecosystemProsperoBrowse: ecosystemWrite("prosperoeden:browse"),
    ecosystemProsperoLaunchPlan: ecosystemWrite("prosperoeden:launch-plan"),
    ecosystemProsperoLaunch: ecosystemWrite("prosperoeden:launch"),
    ecosystemProsperoSaveInventory: ecosystemRead("prosperoeden:saves:inventory"),
    ecosystemEmulatorSaveInventory: ecosystemRead("emulator-saves:inventory"),
    ecosystemEmulatorSaveList: ecosystemRead("emulator-saves:list"),
    ecosystemEmulatorSaveSnapshot: ecosystemWrite("emulator-saves:snapshot"),
    ecosystemEmulatorSaveDownload: e => triggerDownload(invoke("ecosystem:emulator-saves:download", e)),
    ecosystemEmulatorSaveRestorePlan: ecosystemRead("emulator-saves:restore-plan"),
    ecosystemProsperoSaveList: ecosystemRead("prosperoeden:saves:list"),
    ecosystemProsperoSaveSnapshot: ecosystemWrite("prosperoeden:saves:snapshot"),
    ecosystemProsperoSaveDownload: e => triggerDownload(invoke("ecosystem:prosperoeden:saves:download", e)),
    ecosystemHomebrewList: ecosystemRead("homebrew:list"),
    ecosystemHomebrewScan: ecosystemRead("homebrew:scan"),
    ecosystemHomebrewLaunch: (e, t = "") => invoke("ecosystem:homebrew:launch", {
      id: e,
      confirmation: t
    }),
    ecosystemPacbrewCatalog: ecosystemRead("pacbrew:catalog"),
    ecosystemPacbrewRefresh: ecosystemRead("pacbrew:refresh"),
    ecosystemProsperoStoreCatalog: ecosystemRead("prospero-store:catalog"),
    ecosystemProsperoStoreRefresh: ecosystemRead("prospero-store:refresh"),
    ecosystemProsperoStoreApp: e => invoke("ecosystem:prospero-store:app", {
      id: e
    }),
    ecosystemPacbrewPackage: e => invoke("ecosystem:pacbrew:package", {
      name: e
    }),
    ecosystemLinuxLab: ecosystemRead("linux-lab"),
    ecosystemSources: ecosystemRead("sources:list"),
    ecosystemSourceSave: ecosystemWrite("sources:save"),
    ecosystemSourceRemove: e => invoke("ecosystem:sources:remove", {
      id: e,
      confirmation: "VERWIJDER"
    }),
    ecosystemSourceTest: e => invoke("ecosystem:sources:test", {
      id: e
    }),
    ecosystemSourceWebUis: ecosystemRead("sources:webuis"),
    ezRemoteStatus: () => invoke("ezremote:status"),
    ezRemoteDownloads: () => invoke("ezremote:downloads"),
    ezRemoteDownload: e => invoke("ezremote:download", e),
    consoleProfiles: () => invoke("console-profiles:list"),
    consoleIdentity: () => invoke("console:identity"),
    consoleProfilesCompare: () => invoke("console-profiles:comparison"),
    consoleProfileSave: e => invoke("console-profiles:save", e),
    consoleProfileActivate: e => invoke("console-profiles:activate", {
      id: e
    }),
    consoleProfileRemove: e => invoke("console-profiles:remove", {
      id: e,
      confirmation: "VERWIJDER"
    }),
    consoleStorageTopology: () => invoke("console:storage-topology"),
    companionWorkers: () => invoke("companion-workers:list"),
    companionWorkerSave: e => invoke("companion-workers:save", e),
    companionWorkerRemove: e => invoke("companion-workers:remove", {
      id: e,
      confirmation: "VERWIJDER"
    }),
    companionWorkerPair: e => invoke("companion-workers:pair", e),
    companionWorkerCapabilities: e => invoke("companion-workers:capabilities", {
      id: e
    }),
    companionWorkerSubmit: e => invoke("companion-workers:submit", e),
    totpStatus: () => invoke("auth:totp:status"),
    totpBegin: () => invoke("auth:totp:begin"),
    totpConfirm: e => invoke("auth:totp:confirm", {
      code: e
    }),
    totpDisable: e => invoke("auth:totp:disable", {
      code: e,
      confirmation: "UITSCHAKELEN"
    }),
    genericNotificationStatus: () => invoke("notifications:generic:status"),
    genericNotificationSave: e => invoke("notifications:generic:save", e),
    genericNotificationTest: () => invoke("notifications:generic:test"),
    genericNotificationPreview: e => invoke("notifications:generic:preview", {
      rule: e
    }),
    automationSourcesAnalyze: () => invoke("automation:sources:analyze"),
    automationProtectionStatus: () => invoke("automation:protection:eligibility"),
    ecosystemPlugins: ecosystemRead("plugins:list"),
    ecosystemPluginsScan: ecosystemRead("plugins:scan"),
    ecosystemPluginInspect: e => invoke("ecosystem:plugins:inspect", {
      id: e
    }),
    ecosystemPluginToggle: (e, t, a = "") => invoke("ecosystem:plugins:toggle", {
      id: e,
      enabled: t,
      confirmation: a
    }),
    ecosystemPluginInstall: async (e, t = "") => {
      const a = await stagedPickFile(".elf,.prx");
      return a ? invoke("ecosystem:plugins:install", {
        filename: a.name,
        stagedUpload: await stagedUploadFile(a),
        targetRoot: e,
        confirmation: t
      }) : null;
    },
    ecosystemCheats: e => invoke("ecosystem:cheats:list", e || {}),
    ecosystemCheatsSync: ecosystemRead("cheats:sync"),
    ecosystemCheatDeploy: ecosystemWrite("cheats:deploy"),
    ecosystemRemoteSaves: ecosystemRead("saves:remote"),
    ecosystemSaveVault: ecosystemRead("saves:list"),
    ecosystemSaveSnapshot: e => invoke("ecosystem:saves:snapshot", {
      titleId: e
    }),
    ecosystemSaveSnapshotAll: ecosystemRead("saves:snapshot-all"),
    ecosystemSaveDownload: e => triggerDownload(invoke("ecosystem:saves:download", {
      id: e
    })),
    ecosystemSaveDelete: e => invoke("ecosystem:saves:delete", {
      id: e,
      confirmation: "VERWIJDER"
    }),
    ecosystemSaveRestoreCapabilities: ecosystemRead("saves:restore-capabilities"),
    ecosystemSaveVerify: e => invoke("ecosystem:saves:verify", {
      id: e
    }),
    ecosystemSaveRestorePlan: (e, t = "") => invoke("ecosystem:saves:restore-plan", {
      id: e,
      targetUid: t
    }),
    ecosystemSaveRestore: (e, t) => invoke("ecosystem:saves:restore", {
      token: e,
      phrase: t,
      confirmation: "HERSTEL"
    }),
    ecosystemTimeline: (e = {}) => invoke("ecosystem:timeline:status", e),
    ecosystemTimelineConfigure: ecosystemWrite("timeline:configure"),
    ecosystemTimelineExport: (e = {}) => triggerDownload(invoke("ecosystem:timeline:export", e)),
    ecosystemTimelineStart: e => invoke("ecosystem:timeline:start", {
      port: e
    }),
    ecosystemTimelineStop: ecosystemRead("timeline:stop"),
    ecosystemTimelineImport: ecosystemRead("timeline:import"),
    ecosystemItemzflowStatus: ecosystemRead("itemzflow:status"),
    bpgenSdkPairs: () => invoke("bpgen:sdk-pairs"),
    bpgenListMissing: e => invoke("bpgen:list-missing", {
      firmwareLabel: e || ""
    }),
    bpgenListAll: () => invoke("bpgen:list-all-with-local"),
    bpgenPickFolder: () => promptServerPath(translate("shim.backporkOutput", "Backpork output folder:"), "/export"),
    bpgenRun: e => invoke("bpgen:run", e),
    bpgenCancel: () => invoke("bpgen:cancel"),
    bpgenFakelibScan: () => invoke("bpgen:fakelib-scan"),
    bpgenFakelibSetBasedir: e => invoke("bpgen:fakelib-set-basedir", {
      dir: e || null
    }),
    bpgenFakelibPickPup: () => promptServerPath(translate("shim.pupDec", "Path to the decrypted .PUP.dec file:"), "/import/PS5UPDATE.PUP.dec"),
    bpgenFakelibExtract: e => invoke("bpgen:fakelib-extract", e),
    webuiStatus: () => invoke("webui:status"),
    webuiStart: async () => ({
      ok: false,
      ...await invoke("webui:status"),
      error: translate("shim.webuiManaged", "The web server is managed by the Unraid container.")
    }),
    webuiStop: async () => ({
      ok: false,
      ...await invoke("webui:status"),
      error: translate("shim.webuiStop", "Stop or restart Chimera from the Unraid Docker list.")
    }),
    openDonate: () => window.open("/donation.html", "chimera-donation", "popup=yes,width=720,height=760,noopener,noreferrer"),
    logout: async () => {
      await authReady, await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "X-CSRF-Token": csrfToken
        }
      }), location.replace("/server-login.html");
    },
    // Returns a function that removes just this listener (off() removes every listener of a channel).
    on: (e, t) => {
      listeners.has(e) || listeners.set(e, new Set), listeners.get(e).add(t);
      return () => listeners.get(e)?.delete(t);
    },
    off: e => listeners.delete(e)
  }, document.body?.classList.add("web-mode");
  const logoutButton = document.createElement("button");
  logoutButton.type = "button", logoutButton.id = "server-logout", logoutButton.textContent = "Sign out", logoutButton.dataset.i18n = "auth.signOut", 
  logoutButton.setAttribute("aria-label", "Sign out of Chimera server"), logoutButton.addEventListener("click", () => window.pork.logout()), 
  (document.getElementById("sidebar") || document.body)?.appendChild(logoutButton);
}();
