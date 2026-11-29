(function (global) {
  function install(host) {
    function readJsonStorage(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw);
      } catch (_) {
        return fallback;
      }
    }

    function writeJsonStorage(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (_) {}
    }

    function createAppLibrary(platform) {
      const idField = platform.idField;
      let favoritesSwapBusy = false;
      let lastBrowseState = "";
      let catalogRefreshing = false;
      let appsStripSig = "";

      function readFavorites() {
        const list = host.readJsonStorage(platform.favoritesKey, []);
        return Array.isArray(list) ? list.filter((a) => a && a[idField]) : [];
      }

      function writeFavorites(list) {
        host.writeJsonStorage(platform.favoritesKey, Array.isArray(list) ? list : []);
      }

      function readBlacklist() {
        let raw = null;
        try { raw = localStorage.getItem(platform.blacklistKey); } catch (_) {}
        if (raw == null) {
          return platform.defaultBlacklist.map((a) => ({ [idField]: a[idField], label: a.label }));
        }
        try {
          const list = JSON.parse(raw);
          return Array.isArray(list) ? list.filter((a) => a && a[idField]) : [];
        } catch (_) {
          return platform.defaultBlacklist.map((a) => ({ [idField]: a[idField], label: a.label }));
        }
      }

      function writeBlacklist(list) {
        host.writeJsonStorage(platform.blacklistKey, Array.isArray(list) ? list : []);
      }

      function blockedIds() {
        return new Set(readBlacklist().map((a) => String(a[idField])));
      }

      function readCatalog() {
        const cat = host.readJsonStorage(platform.catalogKey, { fetchedAt: 0, apps: [] });
        if (!cat || !Array.isArray(cat.apps)) return { fetchedAt: 0, apps: [] };
        return cat;
      }

      function writeCatalog(apps) {
        host.writeJsonStorage(platform.catalogKey, {
          fetchedAt: Date.now(),
          apps: Array.isArray(apps) ? apps : [],
        });
      }

      function flattenBrowseMedia(node, out, seen) {
        if (!node || typeof node !== "object") return;
        const id = String(node.media_content_id || "");
        if (platform.flatten === "app") {
          const typ = String(node.media_content_type || "").toLowerCase();
          if (typ === "app" && id && id !== "apps" && !seen.has(id)) {
            seen.add(id);
            out.push({
              [idField]: id,
              label: String(node.title || id).trim() || id,
              thumbnail: "/app-icon?id=" + encodeURIComponent(id),
            });
          }
        } else if (node.can_play && id && id !== "Home" && id !== "TV" && !seen.has(id)) {
          seen.add(id);
          out.push({
            [idField]: id,
            label: String(node.title || id).trim() || id,
            thumbnail: node.thumbnail ? String(node.thumbnail) : "",
            media_content_type: node.media_content_type != null ? String(node.media_content_type) : "app",
          });
        }
        const kids = node.children;
        if (Array.isArray(kids)) kids.forEach((child) => flattenBrowseMedia(child, out, seen));
      }

      function isSwitcherApp(app) {
        if (!app || !app[idField]) return false;
        if (!String(app.thumbnail || "").trim()) return false;
        const typ = String(app.media_content_type || "app").toLowerCase();
        if (typ === "game") return false;
        if (blockedIds().has(String(app[idField]))) return false;
        return true;
      }

      function expandableBrowseTargets(node, out, seen) {
        if (!node || typeof node !== "object") return;
        const id = String(node.media_content_id || "");
        const typ = node.media_content_type != null ? String(node.media_content_type) : "";
        if (String(typ).toLowerCase() === "game") return;
        if (node.can_expand && id && !seen.has(typ + "\0" + id)) {
          seen.add(typ + "\0" + id);
          out.push({ media_content_id: id, media_content_type: typ });
        }
        const kids = node.children;
        if (Array.isArray(kids)) {
          kids.forEach((child) => expandableBrowseTargets(child, out, seen));
        }
      }

      async function browseMediaBody(contentType, contentId) {
        const payload = {
          type: "media_player/browse_media",
          entity_id: host.CFG.roles[platform.role],
        };
        if (contentType != null && contentType !== "" && contentId != null && contentId !== "") {
          payload.media_content_type = contentType;
          payload.media_content_id = contentId;
        }
        return host.send(payload);
      }

      function entityInteractive() {
        if (!host.CFG || !host.CFG.roles || !host.CFG.roles[platform.role]) return false;
        const st = host.states[host.CFG.roles[platform.role]] || {};
        const s = String(st.state || "").toLowerCase();
        return !!s && s !== "unavailable" && s !== "unknown";
      }

      async function refreshCatalog() {
        const entityId = host.CFG.roles[platform.role];
        if (!entityId || catalogRefreshing) return readCatalog();
        if (!host.ws || host.ws.readyState !== WebSocket.OPEN) return readCatalog();
        if (!entityInteractive()) return readCatalog();
        catalogRefreshing = true;
        try {
          const root = await browseMediaBody(null, null);
          const apps = [];
          if (platform.refresh === "folders") {
            const seenApps = new Set();
            flattenBrowseMedia(root, apps, seenApps);
            const folders = [];
            const rootKids = Array.isArray(root && root.children) ? root.children : [];
            rootKids.forEach((child) => expandableBrowseTargets(child, folders, new Set()));
            for (const folder of folders) {
              try {
                const branch = await browseMediaBody(folder.media_content_type, folder.media_content_id);
                flattenBrowseMedia(branch, apps, seenApps);
              } catch (_) {}
            }
          } else {
            const kids = Array.isArray(root && root.children) ? root.children : [];
            const appsNode = kids.find((child) => {
              const id = String((child && child.media_content_id) || "");
              const title = String((child && child.title) || "");
              return id === "apps" || title.toLowerCase() === "apps";
            });
            let branch = appsNode || root;
            if (appsNode && appsNode.can_expand && !(Array.isArray(appsNode.children) && appsNode.children.length)) {
              branch = await browseMediaBody(appsNode.media_content_type, appsNode.media_content_id);
            }
            flattenBrowseMedia(branch, apps, new Set());
            if (!apps.length) {
              const names = ((host.states[entityId] || {}).attributes || {}).source_list;
              if (Array.isArray(names)) {
                names.forEach((name) => {
                  const label = String(name || "").trim();
                  if (!label) return;
                  apps.push({ [idField]: "", label, thumbnail: "", sourceName: label });
                });
              }
            }
          }
          if (apps.length) writeCatalog(apps);
          catalogRefreshing = false;
          return readCatalog();
        } catch (_) {
          catalogRefreshing = false;
          return readCatalog();
        }
      }

      function orderedApps() {
        const favs = readFavorites();
        const catalog = readCatalog().apps;
        const blocked = blockedIds();
        const catalogRows = platform.requireId ? catalog.filter((a) => a && a[idField]) : catalog;
        const byId = new Map(catalogRows.map((a) => [a[idField], a]));
        const favIds = new Set();
        const ordered = [];
        favs.forEach((f) => {
          const id = String(f[idField]);
          if (!id || favIds.has(id)) return;
          if (!platform.switcher && blocked.has(id)) return;
          favIds.add(id);
          const c = byId.get(id);
          const entry = {
            [idField]: id,
            label: String(f.label || (c && c.label) || id).trim() || id,
            thumbnail: (c && c.thumbnail) || (platform.iconFallback ? "/app-icon?id=" + encodeURIComponent(id) : ""),
          };
          if (platform.switcher) entry.media_content_type = (c && c.media_content_type) || "app";
          ordered.push(entry);
        });
        catalog
          .filter((a) => a && a[idField] && !favIds.has(a[idField]) && (platform.switcher || !blocked.has(String(a[idField]))))
          .slice()
          .sort((a, b) => String(a.label || "").localeCompare(String(b.label || ""), undefined, { sensitivity: "base" }))
          .forEach((a) => ordered.push(a));
        return platform.switcher ? ordered.filter(isSwitcherApp) : ordered;
      }

      function renderStrip() {
        const grid = host.$(platform.gridId);
        const openBtn = host.$(platform.openButtonId);
        const player = host.CFG.roles[platform.role] ? (host.states[host.CFG.roles[platform.role]] || {}) : {};
        const ready = host.isOn(player.state);
        if (openBtn) openBtn.disabled = !ready;
        if (!grid) return;
        const tiles = orderedApps();
        const sigIds = tiles.map((a) => (
          platform.stripThumb
            ? a[idField] + ":" + a.label + ":" + a.thumbnail
            : a[idField] + ":" + a.label
        )).join(",");
        const sig = (ready ? "1" : "0") + "|" + sigIds;
        if (sig === appsStripSig && grid.childElementCount) {
          grid.querySelectorAll("[" + platform.tileAttr + "]").forEach((btn) => {
            btn.disabled = !ready;
          });
          return;
        }
        appsStripSig = sig;
        if (!tiles.length) {
          grid.innerHTML = `<p class="hint">${host.esc(hintText())}</p>`;
          return;
        }
        grid.innerHTML = tiles.map((app) => {
          return `<button type="button" class="xbox-app-tile" role="listitem" ${platform.tileAttr}="${host.esc(app[idField])}"${ready ? "" : " disabled"} title="${host.esc(app.label)} — double-tap to launch" aria-label="${host.esc(app.label)}">${host.appTileArt(app)}</button>`;
        }).join("");
        grid.querySelectorAll("[" + platform.tileAttr + "]").forEach((btn) => {
          const launch = () => {
            launchApp(btn.dataset[platform.tileDataset]);
            closeAppsSheet();
          };
          if (host.Controls && host.Controls.bindDoubleTap) host.Controls.bindDoubleTap(btn, launch);
          else host.bindImmediate(btn, launch);
        });
        host.normalizeSwitcherTileCrops(grid);
        host.bindArtFallback(grid);
      }

      function openAppsSheet() {
        const sheet = host.$(platform.sheetId);
        if (!sheet) return;
        sheet.classList.remove("hidden");
        renderStrip();
        refreshCatalog().then(() => {
          appsStripSig = "";
          renderStrip();
        });
      }

      function closeAppsSheet() {
        const sheet = host.$(platform.sheetId);
        if (!sheet) return;
        sheet.classList.add("hidden");
      }

      function launchApp(contentId) {
        const entity = host.CFG.roles[platform.role];
        if (!entity || !contentId) return;
        const catalogApp = readCatalog().apps.find((a) => a[idField] === contentId);
        const favApp = readFavorites().find((a) => a[idField] === contentId);
        const label = (catalogApp && catalogApp.label) || (favApp && favApp.label) || "";
        if (platform.launch === "xbox") {
          const thumb = (catalogApp && catalogApp.thumbnail) || "";
          const prev = host.states[entity] || { entity_id: entity, attributes: {} };
          const attrs = Object.assign({}, prev.attributes, {
            media_content_id: contentId,
            media_content_type: "app",
          });
          delete attrs.media_title;
          delete attrs.media_artist;
          delete attrs.media_album_name;
          delete attrs.media_series_title;
          delete attrs.entity_picture;
          delete attrs.entity_picture_local;
          if (label) {
            attrs.app_name = label;
            attrs.media_title = label;
          } else {
            delete attrs.app_name;
          }
          if (thumb) attrs.entity_picture = thumb;
          host.states[entity] = Object.assign({}, prev, {
            state: prev.state && prev.state !== "off" ? prev.state : "on",
            attributes: attrs,
          });
          host.render();
          host.callService("media_player", "play_media", {
            entity_id: entity,
            media_content_id: contentId,
            media_content_type: "app",
          }, false).catch(() => {
            host.showNotice(platform.launchFailed);
          });
          return;
        }
        host.callService("media_player", "play_media", {
          entity_id: entity,
          media_content_id: contentId,
          media_content_type: "app",
        }, false).catch(() => {
          host.showNotice(platform.launchFailed);
        });
        if (label) {
          const prev = host.states[entity] || { entity_id: entity, attributes: {} };
          const attrs = Object.assign({}, prev.attributes, { app_name: label, app_id: contentId });
          host.states[entity] = Object.assign({}, prev, { attributes: attrs });
          host.render();
        }
      }

      function hintText() {
        const cat = readCatalog();
        if (cat.fetchedAt) {
          const when = new Date(cat.fetchedAt);
          const stamp = when.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
          if (!entityInteractive()) return "Last synced " + stamp + ". " + platform.hintWakeRefresh;
          return "Library synced " + stamp + " · " + cat.apps.length + " apps";
        }
        if (!entityInteractive()) return platform.hintWakeLoad;
        return platform.hintLoading;
      }

      function listThumb(entry, catalog, blacklist) {
        const id = entry[idField];
        if (blacklist && platform.blacklistIcon) return "/app-icon?id=" + encodeURIComponent(id);
        const fromCatalog = (catalog && catalog.thumbnail) || "";
        if (fromCatalog) return fromCatalog;
        if (platform.iconFallback) return "/app-icon?id=" + encodeURIComponent(id);
        return "";
      }

      function renderFavorites() {
        const list = host.$(platform.favoritesListId);
        const hint = host.$(platform.catalogHintId);
        if (hint) hint.textContent = hintText();
        if (!list) return;
        const favs = readFavorites();
        if (!favs.length) {
          list.innerHTML = `<li class="hint" style="background:none;box-shadow:none;padding:0">No favorites yet.</li>`;
          return;
        }
        const byId = new Map(readCatalog().apps.map((a) => [a[idField], a]));
        list.innerHTML = favs.map((f, idx) => {
          const catalog = byId.get(f[idField]);
          const app = {
            [idField]: f[idField],
            label: f.label || (catalog && catalog.label) || f[idField],
            thumbnail: listThumb(f, catalog, false),
          };
          return `<li ${platform.rowAttr}="${host.esc(f[idField])}">
            <span class="fav-moves">
              <button type="button" class="ghost fav-up" ${platform.moveAttr}="up" aria-label="Move up"${idx === 0 ? " disabled" : ""}>↑</button>
              <button type="button" class="ghost fav-down" ${platform.moveAttr}="down" aria-label="Move down"${idx === favs.length - 1 ? " disabled" : ""}>↓</button>
            </span>
            <span class="fav-art" aria-hidden="true">${host.appTileArt(app)}</span>
            <span class="fav-label">${host.esc(app.label)}</span>
            <button type="button" class="ghost fav-remove" ${platform.favRemoveAttr}="1" aria-label="Remove">×</button>
          </li>`;
        }).join("");
        host.bindArtFallback(list);
        list.querySelectorAll("[" + platform.moveAttr + "]").forEach((btn) => {
          host.bindImmediate(btn, () => {
            const li = btn.closest("[" + platform.rowAttr + "]");
            if (!li) return;
            moveFavorite(li.dataset[platform.rowDataset], btn.dataset[platform.moveDataset]);
          });
        });
        list.querySelectorAll("[" + platform.favRemoveAttr + "]").forEach((btn) => {
          host.bindImmediate(btn, () => {
            const li = btn.closest("[" + platform.rowAttr + "]");
            if (!li) return;
            writeFavorites(readFavorites().filter((f) => f[idField] !== li.dataset[platform.rowDataset]));
            renderFavorites();
            if (platform.clearStripOnFavoriteRemove) appsStripSig = "";
            renderStrip();
          });
        });
      }

      function syncMoveButtons(list) {
        const rows = [...list.querySelectorAll("li[" + platform.rowAttr + "]")];
        rows.forEach((li, idx) => {
          const up = li.querySelector("[" + platform.moveAttr + '="up"]');
          const down = li.querySelector("[" + platform.moveAttr + '="down"]');
          if (up) up.disabled = idx === 0;
          if (down) down.disabled = idx === rows.length - 1;
        });
      }

      function animateSwap(a, b) {
        const firstA = a.getBoundingClientRect();
        const firstB = b.getBoundingClientRect();
        const parent = a.parentNode;
        if (!parent) return Promise.resolve();

        if (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) {
          parent.insertBefore(b, a);
        } else {
          parent.insertBefore(a, b);
        }

        const lastA = a.getBoundingClientRect();
        const lastB = b.getBoundingClientRect();
        const dyA = firstA.top - lastA.top;
        const dyB = firstB.top - lastB.top;
        if (!dyA && !dyB) return Promise.resolve();

        a.classList.add("fav-swap");
        b.classList.add("fav-swap");
        a.style.transition = "none";
        b.style.transition = "none";
        a.style.transform = "translateY(" + dyA + "px)";
        b.style.transform = "translateY(" + dyB + "px)";

        return new Promise((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              const done = () => {
                a.removeEventListener("transitionend", onEnd);
                b.removeEventListener("transitionend", onEnd);
                clearTimeout(fallback);
                a.classList.remove("fav-swap");
                b.classList.remove("fav-swap");
                a.style.transition = "";
                b.style.transition = "";
                a.style.transform = "";
                b.style.transform = "";
                resolve();
              };
              let remaining = 2;
              const onEnd = (ev) => {
                if (ev.target !== a && ev.target !== b) return;
                if (ev.propertyName && ev.propertyName !== "transform") return;
                remaining -= 1;
                if (remaining <= 0) done();
              };
              const fallback = setTimeout(done, 320);
              a.addEventListener("transitionend", onEnd);
              b.addEventListener("transitionend", onEnd);
              a.style.transition = "transform 220ms ease";
              b.style.transition = "transform 220ms ease";
              a.style.transform = "translateY(0)";
              b.style.transform = "translateY(0)";
            });
          });
        });
      }

      function moveFavorite(contentId, dir) {
        if (favoritesSwapBusy) return;
        const list = host.$(platform.favoritesListId);
        if (!list) return;
        const favs = readFavorites().slice();
        const i = favs.findIndex((f) => f[idField] === contentId);
        if (i < 0) return;
        const j = dir === "up" ? i - 1 : i + 1;
        if (j < 0 || j >= favs.length) return;

        const rows = [...list.querySelectorAll("li[" + platform.rowAttr + "]")];
        const a = rows[i];
        const b = rows[j];
        if (!a || !b) {
          const tmp = favs[i];
          favs[i] = favs[j];
          favs[j] = tmp;
          writeFavorites(favs);
          renderFavorites();
          renderStrip();
          return;
        }

        const tmp = favs[i];
        favs[i] = favs[j];
        favs[j] = tmp;
        writeFavorites(favs);
        favoritesSwapBusy = true;
        animateSwap(a, b).then(() => {
          syncMoveButtons(list);
          favoritesSwapBusy = false;
        });
        renderStrip();
      }

      function renderBlacklist() {
        const list = host.$(platform.blacklistListId);
        if (!list) return;
        const blocked = readBlacklist();
        if (!blocked.length) {
          list.innerHTML = `<li class="hint" style="background:none;box-shadow:none;padding:0">Nothing hidden.</li>`;
          return;
        }
        const byId = new Map(readCatalog().apps.map((a) => [a[idField], a]));
        list.innerHTML = blocked.map((f) => {
          const catalog = byId.get(f[idField]);
          const app = {
            [idField]: f[idField],
            label: f.label || (catalog && catalog.label) || f[idField],
            thumbnail: listThumb(f, catalog, true),
          };
          return `<li ${platform.rowAttr}="${host.esc(f[idField])}">
            <span class="fav-art" aria-hidden="true">${host.appTileArt(app)}</span>
            <span class="fav-label">${host.esc(app.label)}</span>
            <button type="button" class="ghost fav-remove" ${platform.blRemoveAttr}="1" aria-label="Remove from blacklist">×</button>
          </li>`;
        }).join("");
        host.bindArtFallback(list);
        list.querySelectorAll("[" + platform.blRemoveAttr + "]").forEach((btn) => {
          host.bindImmediate(btn, () => {
            const li = btn.closest("[" + platform.rowAttr + "]");
            if (!li) return;
            writeBlacklist(readBlacklist().filter((f) => f[idField] !== li.dataset[platform.rowDataset]));
            renderBlacklist();
            renderBlacklistPicker();
            appsStripSig = "";
            renderStrip();
          });
        });
      }

      function fillPicker(picker, spec) {
        if (!picker || picker.classList.contains("hidden")) return;
        const selectedIds = spec.selectedIds();
        let apps = readCatalog().apps.slice();
        if (platform.requireId) apps = apps.filter((a) => a && a[idField]);
        apps.sort((a, b) => String(a.label || "").localeCompare(String(b.label || ""), undefined, { sensitivity: "base" }));
        if (!apps.length) {
          picker.innerHTML = `<p class="hint">${host.esc(hintText())}</p>`;
          return;
        }
        picker.innerHTML = apps.map((a) => {
          const on = selectedIds.has(a[idField]);
          return `<button type="button" class="xbox-lib-tile${on ? " selected" : ""}" ${spec.idAttr}="${host.esc(a[idField])}" ${spec.labelAttr}="${host.esc(a.label)}" aria-pressed="${on ? "true" : "false"}" aria-label="${host.esc(a.label)}" title="${host.esc(a.label)}">${host.appTileArt(a)}</button>`;
        }).join("");
        if (platform.bindPickerArt) host.bindArtFallback(picker);
        picker.querySelectorAll("[" + spec.idAttr + "]").forEach((btn) => {
          const toggle = () => {
            const id = btn.dataset[spec.idDataset];
            const label = btn.dataset[spec.labelDataset] || id;
            let list = spec.read().slice();
            const selected = list.some((f) => f[idField] === id);
            if (selected) list = list.filter((f) => f[idField] !== id);
            else list.push({ [idField]: id, label });
            spec.write(list);
            if (platform.rerenderPicker) {
              spec.renderList();
              fillPicker(picker, spec);
            } else {
              if (selected) {
                btn.classList.remove("selected");
                btn.setAttribute("aria-pressed", "false");
              } else {
                btn.classList.add("selected");
                btn.setAttribute("aria-pressed", "true");
              }
              spec.renderList();
            }
            if (spec.clearStrip) appsStripSig = "";
            renderStrip();
          };
          if (host.Controls && host.Controls.bindDoubleTap) host.Controls.bindDoubleTap(btn, toggle);
          else host.bindImmediate(btn, toggle);
        });
      }

      function renderBlacklistPicker() {
        fillPicker(host.$(platform.blacklistPickerId), {
          idAttr: platform.blIdAttr,
          idDataset: platform.blIdDataset,
          labelAttr: platform.blLabelAttr,
          labelDataset: platform.blLabelDataset,
          selectedIds: blockedIds,
          read: readBlacklist,
          write: writeBlacklist,
          renderList: renderBlacklist,
          clearStrip: true,
        });
      }

      function renderLibraryPicker() {
        fillPicker(host.$(platform.libraryPickerId), {
          idAttr: platform.libIdAttr,
          idDataset: platform.libIdDataset,
          labelAttr: platform.libLabelAttr,
          labelDataset: platform.libLabelDataset,
          selectedIds() {
            return new Set(readFavorites().map((f) => f[idField]));
          },
          read: readFavorites,
          write: writeFavorites,
          renderList: renderFavorites,
          clearStrip: platform.clearStripOnLibrary,
        });
      }

      function maybeRefresh() {
        const player = host.CFG.roles[platform.role] ? (host.states[host.CFG.roles[platform.role]] || {}) : {};
        const sig = String(player.state || "");
        if (sig === lastBrowseState) return;
        lastBrowseState = sig;
        if (!entityInteractive()) return;
        refreshCatalog().then(() => {
          renderStrip();
          if (host.settingsSheet && !host.settingsSheet.classList.contains("hidden")) {
            renderFavorites();
            renderBlacklist();
            renderLibraryPicker();
            renderBlacklistPicker();
          }
        });
      }

      if (platform.role === "appletv") {
        return {
          getAtvFavorites: readFavorites,
          setAtvFavorites: writeFavorites,
          getAtvBlacklist: readBlacklist,
          setAtvBlacklist: writeBlacklist,
          atvBlacklistedIds: blockedIds,
          getAtvCatalog: readCatalog,
          setAtvCatalog: writeCatalog,
          flattenAtvApps: flattenBrowseMedia,
          atvEntityInteractive: entityInteractive,
          browseAtvMedia: browseMediaBody,
          refreshAtvCatalog: refreshCatalog,
          orderedAtvApps: orderedApps,
          atvCatalogHint: hintText,
          renderAtvAppsStrip: renderStrip,
          openAtvAppsSheet: openAppsSheet,
          closeAtvAppsSheet: closeAppsSheet,
          launchAtvApp: launchApp,
          renderAtvFavoritesSettings: renderFavorites,
          renderAtvBlacklistSettings: renderBlacklist,
          renderAtvLibraryPicker: renderLibraryPicker,
          renderAtvBlacklistPicker: renderBlacklistPicker,
          maybeRefreshAtvCatalog: maybeRefresh,
        };
      }

      return {
        getFavoriteApps: readFavorites,
        setFavoriteApps: writeFavorites,
        getBlacklistApps: readBlacklist,
        setBlacklistApps: writeBlacklist,
        blacklistedProductIds: blockedIds,
        getXboxAppCatalog: readCatalog,
        setXboxAppCatalog: writeCatalog,
        flattenBrowseMedia,
        isSwitcherApp,
        expandableBrowseTargets,
        browseXboxMedia: browseMediaBody,
        refreshXboxAppCatalog: refreshCatalog,
        xboxEntityInteractive: entityInteractive,
        orderedXboxApps: orderedApps,
        renderXboxAppsStrip: renderStrip,
        openXboxAppsSheet: openAppsSheet,
        closeXboxAppsSheet: closeAppsSheet,
        launchXboxApp: launchApp,
        catalogHintText: hintText,
        renderFavoritesSettings: renderFavorites,
        syncFavoriteMoveButtons: syncMoveButtons,
        animateFavoriteSwap: animateSwap,
        moveFavorite,
        renderBlacklistSettings: renderBlacklist,
        renderBlacklistPicker,
        renderLibraryPicker,
        maybeRefreshXboxCatalog: maybeRefresh,
      };
    }

    function appThumbSrc(thumbnail) {
      if (!thumbnail) return "";
      return String(thumbnail).indexOf("/api/") === 0
        ? "/media-art?src=" + encodeURIComponent(thumbnail)
        : String(thumbnail);
    }

    function appTileArt(app) {
      const mono = String(app.label || "?").trim().charAt(0).toUpperCase() || "?";
      if (app.thumbnail) {
        const src = host.appThumbSrc(app.thumbnail);
        return `<img src="${host.esc(src)}" alt="" data-fallback="${host.esc(mono)}" crossorigin="anonymous" decoding="async" />`;
      }
      return `<span class="app-mono" aria-hidden="true">${host.esc(mono)}</span>`;
    }

    function bindArtFallback(root) {
      if (!root) return;
      root.querySelectorAll("img[data-fallback]").forEach((img) => {
        img.addEventListener("error", () => {
          const span = document.createElement("span");
          span.className = "app-mono";
          span.setAttribute("aria-hidden", "true");
          span.textContent = img.dataset.fallback || "?";
          img.replaceWith(span);
        });
      });
    }

    function colorDist(a, b) {
      const dr = a[0] - b[0];
      const dg = a[1] - b[1];
      const db = a[2] - b[2];
      return Math.sqrt(dr * dr + dg * dg + db * db);
    }

    function measureLogoBounds(img) {
      const w = img.naturalWidth || 0;
      const h = img.naturalHeight || 0;
      if (!w || !h) return null;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      try {
        ctx.drawImage(img, 0, 0);
      } catch (_) {
        return null;
      }
      let data;
      try {
        data = ctx.getImageData(0, 0, w, h).data;
      } catch (_) {
        return null;
      }
      const sample = (x, y) => {
        const i = (y * w + x) * 4;
        return [data[i], data[i + 1], data[i + 2], data[i + 3]];
      };
      const points = [
        [2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3],
        [Math.floor(w / 2), 2], [Math.floor(w / 2), h - 3],
        [2, Math.floor(h / 2)], [w - 3, Math.floor(h / 2)],
      ];
      const bg = [0, 0, 0];
      points.forEach(([x, y]) => {
        const p = sample(x, y);
        bg[0] += p[0];
        bg[1] += p[1];
        bg[2] += p[2];
      });
      bg[0] /= points.length;
      bg[1] /= points.length;
      bg[2] /= points.length;

      const step = Math.max(1, Math.floor(Math.min(w, h) / 420));
      let x0 = w;
      let y0 = h;
      let x1 = 0;
      let y1 = 0;
      let hits = 0;
      for (let y = 0; y < h; y += step) {
        for (let x = 0; x < w; x += step) {
          const i = (y * w + x) * 4;
          if (data[i + 3] < 8) continue;
          if (host.colorDist([data[i], data[i + 1], data[i + 2]], bg) <= 28) continue;
          hits += 1;
          if (x < x0) x0 = x;
          if (y < y0) y0 = y;
          if (x > x1) x1 = x;
          if (y > y1) y1 = y;
        }
      }
      if (!hits) {
        const side = Math.min(w, h);
        return {
          x: Math.floor((w - side) / 2),
          y: Math.floor((h - side) / 2),
          w: side,
          h: side,
          cx: w / 2,
          cy: h / 2,
          rel: 1,
        };
      }
      const bw = x1 - x0 + 1;
      const bh = y1 - y0 + 1;
      return {
        x: x0,
        y: y0,
        w: bw,
        h: bh,
        cx: x0 + bw / 2,
        cy: y0 + bh / 2,
        rel: Math.max(bw / w, bh / h),
      };
    }

    function cropLogoNormalized(img, maxRel, pad, bounds) {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const found = bounds === undefined ? host.measureLogoBounds(img) : bounds;
      if (!found) return null;
      const minDim = Math.min(w, h);
      const side = Math.max(1, Math.min(minDim, Math.ceil(maxRel * pad * minDim)));
      let x = Math.round(found.cx - side / 2);
      let y = Math.round(found.cy - side / 2);
      x = Math.max(0, Math.min(w - side, x));
      y = Math.max(0, Math.min(h - side, y));
      const canvas = document.createElement("canvas");
      canvas.width = side;
      canvas.height = side;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, x, y, side, side, 0, 0, side, side);
      try {
        return canvas.toDataURL("image/png");
      } catch (_) {
        return null;
      }
    }

    function waitForImage(img) {
      if (img.complete && img.naturalWidth) return Promise.resolve(img);
      return new Promise((resolve) => {
        const done = () => resolve(img);
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
      });
    }

    function normalizeSwitcherTileCrops(grid) {
      if (!grid) return;
      const imgs = [...grid.querySelectorAll("img")];
      if (!imgs.length) return;
      Promise.all(imgs.map(host.waitForImage)).then(() => {
        const ready = imgs.filter((img) => img.naturalWidth > 0 && img.naturalHeight > 0);
        if (!ready.length) return;
        const measured = ready.map((img) => ({
          img,
          key: img.currentSrc || img.src,
          bounds: host.measureLogoBounds(img),
        }));
        let maxRel = 0;
        measured.forEach((row) => {
          if (row.bounds && row.bounds.rel > maxRel) maxRel = row.bounds.rel;
        });
        if (!(maxRel > 0)) maxRel = 0.85;
        const pad = 1.28;
        measured.forEach((row) => {
          const cached = host.appLogoCropCache.get(row.key);
          if (cached) {
            if (row.img.src !== cached) row.img.src = cached;
            row.img.classList.add("logo-crop");
            return;
          }
          const dataUrl = host.cropLogoNormalized(row.img, maxRel, pad, row.bounds);
          if (!dataUrl) return;
          host.appLogoCropCache.set(row.key, dataUrl);
          row.img.src = dataUrl;
          row.img.removeAttribute("crossorigin");
          row.img.classList.add("logo-crop");
        });
      });
    }

    host.readJsonStorage = readJsonStorage;
    host.writeJsonStorage = writeJsonStorage;
    host.createAppLibrary = createAppLibrary;
    host.appThumbSrc = appThumbSrc;
    host.appTileArt = appTileArt;
    host.bindArtFallback = bindArtFallback;
    host.colorDist = colorDist;
    host.measureLogoBounds = measureLogoBounds;
    host.cropLogoNormalized = cropLogoNormalized;
    host.waitForImage = waitForImage;
    host.normalizeSwitcherTileCrops = normalizeSwitcherTileCrops;
  }

  global.TheaterLibrary = { install };
})(window);
