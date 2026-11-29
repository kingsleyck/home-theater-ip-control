(function (global) {
  function install(host) {
    function defaultHaUrl() {
      if (location.pathname.includes("/local/")) return location.origin;
      return "http://homeassistant.local";
    }

    function apiBase() {
      return host.haUrl.replace(/\/$/, "");
    }

    function wsUrl() {
      const u = new URL(host.apiBase());
      u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
      u.pathname = "/api/websocket";
      u.search = "";
      u.hash = "";
      return u.toString();
    }

    function setLive(ok) {
      if (ok) {
        host.reconnectBtn.hidden = true;
        host.reconnectBtn.classList.remove("down");
        host.reconnectBtn.textContent = "Live";
        return;
      }
      const show = host.reconnectAttempt >= host.RECONNECT_UI_AFTER || host.authRejected;
      host.reconnectBtn.hidden = !show;
      host.reconnectBtn.textContent = "Offline";
      host.reconnectBtn.classList.toggle("down", show);
    }

    function send(payload) {
      const id = host.msgId++;
      payload = Object.assign({ id }, payload);
      return new Promise((resolve, reject) => {
        host.pending.set(id, { resolve, reject });
        if (!host.ws || host.ws.readyState !== WebSocket.OPEN) {
          host.pending.delete(id);
          reject(new Error("not connected"));
          return;
        }
        host.ws.send(JSON.stringify(payload));
      });
    }

    function callService(domain, service, data, wait) {
      const payload = {
        type: "call_service",
        domain,
        service,
        target: data && data.entity_id ? { entity_id: data.entity_id } : undefined,
        service_data: data,
      };
      if (wait === false) {
        const id = host.msgId++;
        if (!host.ws || host.ws.readyState !== WebSocket.OPEN) {
          return Promise.reject(new Error("not connected"));
        }
        host.pending.set(id, {
          resolve: () => {},
          reject: (err) => {
            if (domain === "script") host.startKey = null;
            host.showNotice(err.message);
          },
        });
        host.ws.send(JSON.stringify(Object.assign({ id }, payload)));
        return Promise.resolve();
      }
      return host.send(payload);
    }

    function applyEntityDiff(diff) {
      // Match home-assistant-js-websocket: additions merge, removals delete.
      // Without "-" handling, media_title/app_name stick after switching Xbox apps.
      if (diff.a) {
        for (const [eid, patch] of Object.entries(diff.a)) {
          host.states[eid] = {
            entity_id: eid,
            state: patch.s !== undefined ? patch.s : patch.state,
            attributes: Object.assign({}, patch.a || patch.attributes || {}),
          };
        }
      }
      if (diff.c) {
        for (const [eid, change] of Object.entries(diff.c)) {
          const prev = host.states[eid] || { entity_id: eid, attributes: {} };
          const toAdd = change["+"] || {};
          const toRemove = change["-"] || {};
          const next = Object.assign({ entity_id: eid, attributes: prev.attributes || {} }, prev);
          if (toAdd.s !== undefined) next.state = toAdd.s;
          if (toAdd.state !== undefined) next.state = toAdd.state;
          const attrsChanged = !!(toAdd.a || toAdd.attributes || toRemove.a);
          let attrs = attrsChanged ? Object.assign({}, next.attributes) : next.attributes;
          if (toAdd.a) Object.assign(attrs, toAdd.a);
          if (toAdd.attributes) attrs = Object.assign({}, toAdd.attributes);
          if (toRemove.a) {
            for (const key of toRemove.a) delete attrs[key];
          }
          if (toAdd.a) {
            for (const [key, value] of Object.entries(toAdd.a)) {
              if (value === null) delete attrs[key];
            }
          }
          if (attrsChanged) next.attributes = attrs;
          host.states[eid] = next;
        }
      }
      if (diff.r) {
        for (const eid of diff.r) delete host.states[eid];
      }
    }

    function handleMessage(ev) {
      const msg = JSON.parse(ev.data);
      if (msg.type === "auth_required") {
        host.ws.send(JSON.stringify({ type: "auth", access_token: host.token }));
        return;
      }
      if (msg.type === "auth_invalid") {
        host.authRejected = true;
        host.wantLive = false;
        host.setLive(false);
        host.pending.forEach((p) => p.reject(new Error("auth")));
        host.pending.clear();
        host.render();
        return;
      }
      if (msg.type === "auth_ok") {
        host.reconnectAttempt = 0;
        host.setLive(true);
        host.send({ type: "get_states" })
          .then((list) => {
            host.states = {};
            for (const s of list || []) {
              if (host.entityIds.includes(s.entity_id)) host.states[s.entity_id] = s;
            }
            host.render();
            return host.send({ type: "subscribe_entities", entity_ids: host.entityIds });
          })
          .catch(() => {});
        return;
      }
      if (msg.id && host.pending.has(msg.id)) {
        const p = host.pending.get(msg.id);
        host.pending.delete(msg.id);
        if (msg.success === false) p.reject(new Error((msg.error && msg.error.message) || "failed"));
        else p.resolve(msg.result);
        return;
      }
      if (msg.type === "event" && msg.event) {
        host.applyEntityDiff(msg.event);
        host.render();
      }
    }

    function clearReconnectTimer() {
      if (!host.reconnectTimer) return;
      clearTimeout(host.reconnectTimer);
      host.reconnectTimer = 0;
    }

    function scheduleReconnect() {
      if (!host.wantLive || host.reconnectTimer) return;
      if (host.ws && (host.ws.readyState === WebSocket.OPEN || host.ws.readyState === WebSocket.CONNECTING)) return;
      const delay = host.reconnectAttempt === 0 ? 0 : Math.min(8000, 400 * Math.pow(2, host.reconnectAttempt - 1));
      host.reconnectAttempt += 1;
      host.setLive(false);
      host.reconnectTimer = setTimeout(() => {
        host.reconnectTimer = 0;
        host.connectWs();
      }, delay);
      if (typeof host.reconnectTimer.unref === "function") host.reconnectTimer.unref();
    }

    function ensureConnected() {
      if (!host.wantLive) return;
      if (host.ws && (host.ws.readyState === WebSocket.OPEN || host.ws.readyState === WebSocket.CONNECTING)) return;
      host.reconnectAttempt = 0;
      host.connectWs();
    }

    function onWake() {
      if (!host.wantLive) return;
      host.reconnectAttempt = 0;
      host.connectWs();
    }

    function onVisibility() {
      if (document.visibilityState === "hidden") {
        host.backgrounded = true;
        return;
      }
      if (host.backgrounded) {
        host.backgrounded = false;
        host.onWake();
      }
    }

    function onPageShow(ev) {
      if (ev && ev.persisted) host.onWake();
      else host.ensureConnected();
    }

    function connectWs() {
      if (!host.wantLive) return;
      host.clearReconnectTimer();
      const prev = host.ws;
      host.ws = null;
      if (prev) {
        try { prev.close(); } catch (_) {}
      }
      host.pending.forEach((p) => p.reject(new Error("reconnect")));
      host.pending.clear();
      const sock = new WebSocket(host.wsUrl());
      host.ws = sock;
      sock.addEventListener("open", () => {
        if (host.ws === sock) host.setLive(false);
      });
      sock.addEventListener("close", () => {
        if (host.ws !== sock) return;
        host.setLive(false);
        host.scheduleReconnect();
      });
      sock.addEventListener("error", () => {
        if (host.ws === sock) host.setLive(false);
      });
      sock.addEventListener("message", host.handleMessage);
    }

    host.defaultHaUrl = defaultHaUrl;
    host.apiBase = apiBase;
    host.wsUrl = wsUrl;
    host.setLive = setLive;
    host.send = send;
    host.callService = callService;
    host.applyEntityDiff = applyEntityDiff;
    host.handleMessage = handleMessage;
    host.clearReconnectTimer = clearReconnectTimer;
    host.scheduleReconnect = scheduleReconnect;
    host.ensureConnected = ensureConnected;
    host.onWake = onWake;
    host.onVisibility = onVisibility;
    host.onPageShow = onPageShow;
    host.connectWs = connectWs;
  }

  global.TheaterHa = { install };
})(window);
