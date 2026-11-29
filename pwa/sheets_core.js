(function (global) {
  function install(host) {
    function fmtClock(sec) {
      if (!Number.isFinite(sec) || sec < 0) return "";
      sec = Math.floor(sec);
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      if (h) return h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
      return m + ":" + String(s).padStart(2, "0");
    }

    function mediaClock(st) {
      const a = (st && st.attributes) || {};
      const dur = Number(a.media_duration);
      let pos = Number(a.media_position);
      if (!Number.isFinite(dur) || dur <= 0) return null;
      if (!Number.isFinite(pos) || pos < 0) pos = 0;
      if (st.state === "playing" && a.media_position_updated_at) {
        const t = Date.parse(a.media_position_updated_at);
        if (!Number.isNaN(t)) pos += (Date.now() - t) / 1000;
      }
      pos = Math.max(0, Math.min(dur, pos));
      return { pos, dur };
    }

    function artSrc(st) {
      const a = (st && st.attributes) || {};
      const pic = a.entity_picture || a.entity_picture_local || "";
      if (!pic) return "";
      if (/^https?:\/\//i.test(pic)) return pic;
      if (pic.charAt(0) === "/") return "/media-art?src=" + encodeURIComponent(pic);
      return "";
    }

    function fillNowPlaying(prefix, st) {
      const box = host.$(prefix + "-now");
      if (!box) return;
      const art = host.$(prefix + "-art");
      const titleEl = host.$(prefix + "-title");
      const subEl = host.$(prefix + "-sub");
      const track = host.$(prefix + "-track");
      const fill = host.$(prefix + "-fill");
      const a = (st && st.attributes) || {};
      const title = a.media_title || a.media_album_name || a.app_name || "";
      const kind = host.MEDIA_KIND[a.media_content_type] || "";
      const extra = a.media_artist || a.media_series_title || a.media_channel || "";
      const clock = host.mediaClock(st);
      const src = host.artSrc(st);
      const has = !!(title || clock || src || extra || kind);
      box.classList.toggle("hidden", !has);
      if (!has) return;
      titleEl.textContent = title || (st.state === "paused" ? "Paused" : "Playing");
      const bits = [];
      if (kind) bits.push(kind);
      if (extra && extra !== title) bits.push(extra);
      if (clock) bits.push(host.fmtClock(clock.pos) + " / " + host.fmtClock(clock.dur));
      subEl.textContent = bits.join(" · ");
      subEl.classList.toggle("hidden", !bits.length);
      if (clock) {
        track.classList.remove("hidden");
        fill.style.width = ((clock.pos / clock.dur) * 100) + "%";
      } else track.classList.add("hidden");
      if (src) {
        art.classList.remove("hidden");
        if (art.dataset.src !== src) {
          art.dataset.src = src;
          art.src = src;
        }
      } else {
        art.classList.add("hidden");
        art.removeAttribute("src");
        delete art.dataset.src;
      }
    }

    function tickClocks() {
      host.fillNowPlaying("xbox", host.states[host.CFG.roles.xbox] || {});
      host.fillNowPlaying("disc", host.states[host.CFG.roles.bluray] || {});
      if (host.CFG.roles.appletv) {
        host.fillNowPlaying("appletv", host.states[host.CFG.roles.appletv] || {});
      }
    }

    function mediaTicking() {
      const roles = [host.CFG.roles.xbox, host.CFG.roles.bluray, host.CFG.roles.appletv].filter(Boolean);
      return roles.some((id) => host.mediaClock(host.states[id] || {}));
    }

    function avrAudioInfo(avr) {
      const info = (avr.attributes || {}).audio_information;
      return info && typeof info === "object" ? info : {};
    }

    function avrAudioFormat(avr) {
      const info = host.avrAudioInfo(avr);
      return String(info.input_signal_format || info.format || "").trim();
    }

    function avrAudioShort(format) {
      const s = String(format || "");
      if (!s) return "";
      if (/atmos/i.test(s)) return "Atmos";
      if (/truehd/i.test(s)) return "TrueHD";
      if (/dts:?x/i.test(s)) return "DTS:X";
      if (/dts-?hd|master audio/i.test(s)) return "DTS-HD";
      if (/digital\s*plus|dd\+/i.test(s)) return "DD+";
      if (/dolby\s*digital|\bdd\b/i.test(s)) return "DD";
      if (/\bpcm\b/i.test(s)) return "PCM";
      if (s.length > 12) return s.slice(0, 11) + "…";
      return s;
    }

    function avrModeLabel(avr) {
      const codec = host.avrAudioShort(host.avrAudioFormat(avr));
      if (codec && host.isAvrOn(avr)) return codec;
      const attrs = avr.attributes || {};
      const game = String(attrs.source || "").includes("GAME");
      const mode = String(attrs.sound_mode || "");
      let short = avr.state || "";
      if (mode === "DIRECT") short = "";
      else if (/ATMOS/i.test(mode)) short = "Atmos";
      else if (mode) short = mode.split(/[·\/]/)[0].trim() || mode;
      if (short.length > 12) short = short.slice(0, 11) + "…";
      if (!short) return game ? "GAME" : (avr.state || "");
      return game ? "GAME · " + short : short;
    }

    function esc(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function pretty(s) {
      const raw = String(s || "").trim();
      if (!raw || raw === "unknown" || raw === "unavailable" || raw === "none") return "";
      const map = {
        frame_adapt_hdr: "Frame Adapt HDR",
        hdr10: "HDR10",
        "hdr10+": "HDR10+",
        hlg: "HLG",
        sdr: "SDR",
        sdr1: "SDR 1",
        sdr2: "SDR 2",
        hdr1: "HDR 1",
        hdr2: "HDR 2",
        filmmaker: "Filmmaker",
        cinema: "Cinema",
        natural: "Natural",
        hdmi1: "HDMI 1",
        hdmi2: "HDMI 2",
        bt2020: "BT.2020",
        "bt2020(constant_luminance)": "BT.2020",
        "bt2020(non-constant_luminance)": "BT.2020",
        bt709: "BT.709",
        no_data: "",
      };
      if (map[raw.toLowerCase()]) return map[raw.toLowerCase()];
      return raw.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    }

    function entityReady(st) {
      const s = String((st && st.state) || "").toLowerCase();
      return !!s && s !== "unavailable" && s !== "unknown";
    }

    function factRow(label, value, locked) {
      const v = value == null || value === "" ? "—" : String(value);
      return `<div class="fact"><dt>${host.esc(label)}</dt><dd class="${locked ? "locked" : ""}">${host.esc(v)}</dd></div>`;
    }

    function factsBox(rows) {
      return `<dl class="facts">${rows.join("")}</dl>`;
    }

    function chip(label, selected, attrs) {
      return `<button type="button" class="mode-chip${selected ? " active" : ""}" ${attrs}>${host.esc(label)}</button>`;
    }

    function st(role) {
      return host.states[host.CFG.roles[role]] || {};
    }

    function sheetSignature() {
      const avr = host.st("avr");
      return [
        host.sheetDevice,
        host.st("display").state,
        host.st("displayInput").state,
        host.st("displayPictureMode").state,
        host.st("displaySource").state,
        host.st("displayContentType").state,
        host.st("processor").state,
        host.st("processorInput").state,
        host.st("processorVideo").state,
        avr.state,
        (avr.attributes || {}).sound_mode,
        host.avrAudioFormat(avr),
        (avr.attributes || {}).is_volume_muted,
        host.st("bluray").state,
        host.st("xbox").state,
        host.st("appletv").state,
        (host.st("appletv").attributes || {}).app_name,
        (host.st("appletv").attributes || {}).media_title,
      ].join("|");
    }

    function sheetContext() {
      return {
        st: host.st,
        deviceKicker: host.deviceKicker,
        deviceTitle: host.deviceTitle,
        deviceLive: host.deviceLive,
        deviceBody: host.deviceBody,
        entityReady: host.entityReady,
        pretty: host.pretty,
        factsBox: host.factsBox,
        factRow: host.factRow,
        chip: host.chip,
        esc: host.esc,
        isOn: host.isOn,
        isAvrOn: host.isAvrOn,
        avrModeLabel: host.avrModeLabel,
        avrAudioInfo: host.avrAudioInfo,
        avrAudioFormat: host.avrAudioFormat,
      };
    }

    function applySheetHeading(id) {
      const pills = host.CFG && Array.isArray(host.CFG.pills) ? host.CFG.pills : [];
      const spec = pills.find((item) => item && item.id === id);
      if (host.deviceTitle) host.deviceTitle.textContent = (spec && spec.label) || id || "Device";
      if (host.deviceKicker) host.deviceKicker.textContent = (spec && spec.kicker) || "";
    }

    function renderSheet(force) {
      if (!host.sheetDevice || !host.deviceSheet) return;
      host.deviceSheet.classList.remove("hidden");
      const sig = host.sheetSignature();
      if (!force && sig === host.sheetSig && host.deviceBody.childElementCount) {
        if (host.sheetDevice === "xbox") host.fillNowPlaying("sheet-xbox", host.st("xbox"));
        if (host.sheetDevice === "panasonic") host.fillNowPlaying("sheet-disc", host.st("bluray"));
        if (host.sheetDevice === "appletv") host.fillNowPlaying("sheet-appletv", host.st("appletv"));
        return;
      }
      host.sheetSig = sig;
      const renderer = global.TheaterSheets && global.TheaterSheets[host.sheetDevice];
      if (typeof renderer !== "function") return;
      renderer(sheetContext());
      applySheetHeading(host.sheetDevice);
      host.deviceBody.querySelectorAll("button").forEach((btn) => {
        host.bindImmediate(btn, () => host.handleSheetButton(btn));
      });
      if (host.sheetDevice === "xbox") host.fillNowPlaying("sheet-xbox", host.st("xbox"));
      if (host.sheetDevice === "panasonic") host.fillNowPlaying("sheet-disc", host.st("bluray"));
      if (host.sheetDevice === "appletv") host.fillNowPlaying("sheet-appletv", host.st("appletv"));
    }

    function handleSheetButton(btn) {
      if (btn.disabled) return;
      if (btn.dataset.select && btn.dataset.option) {
        host.callService("select", "select_option", {
          entity_id: host.CFG.roles[btn.dataset.select],
          option: btn.dataset.option,
        }, false).catch(() => {
          host.showNotice("Could not change picture mode.");
        });
        return;
      }
      if (btn.dataset.sound) {
        host.callService("media_player", "select_sound_mode", {
          entity_id: host.CFG.roles.avr,
          sound_mode: btn.dataset.sound,
        }, false).catch(() => {
          host.showNotice("Could not change listening mode.");
        });
        return;
      }
      if (btn.dataset.osd) {
        fetch("/onkyo-osd?cmd=" + encodeURIComponent(btn.dataset.osd), {
          method: "POST",
          cache: "no-store",
        }).then((res) => {
          if (!res.ok) throw new Error("osd");
        }).catch(() => {
          host.showNotice("Onkyo setup command failed.");
        });
        return;
      }
      if (btn.dataset.sheet === "lumagenRestart") {
        host.helpUntil = Date.now() + 4000;
        host.callService("button", "press", { entity_id: host.CFG.roles.lumagenRestart }, false).catch(() => {
          host.helpUntil = 0;
          host.showNotice("Lumagen output restart failed.");
        });
        return;
      }
      if (btn.dataset.sheet === "lumagenReload") {
        host.callService("button", "press", { entity_id: host.CFG.roles.processorReload }, false).catch(() => {
          host.showNotice("Lumagen reload failed.");
        });
        return;
      }
      if (btn.dataset.sheet === "openSettings") {
        host.closeSheet();
        host.openSettings();
        return;
      }
      if (btn.dataset.disc) {
        host.callService("remote", "send_command", {
          entity_id: host.CFG.roles.blurayRemote,
          command: btn.dataset.disc,
        }, false).catch(() => {
          host.showNotice("Panasonic command failed.");
        });
        return;
      }
      if (btn.dataset.xbox) {
        host.callService("remote", "send_command", {
          entity_id: host.CFG.roles.xboxRemote,
          command: btn.dataset.xbox,
        }, false).catch(() => {
          host.showNotice("Xbox command failed.");
        });
      }
    }

    function openSheet(id) {
      host.sheetDevice = id;
      host.render();
    }

    function closeSheet() {
      host.sheetDevice = null;
      host.sheetSig = "";
      if (host.deviceSheet) host.deviceSheet.classList.add("hidden");
    }

    function pillDetail(stObj) {
      const t = String(((stObj.attributes || {}).media_title) || "").trim();
      const s = String(stObj.state || "").toLowerCase();
      if (t && ["playing", "paused", "idle"].includes(s)) {
        return t.length > 14 ? t.slice(0, 13) + "…" : t;
      }
      return stObj.state;
    }

    function pillText(spec) {
      const role = (spec.roles && spec.roles[0]) || "";
      const primary = host.states[host.CFG.roles[role]] || {};
      if (spec.detail === "processor") {
        const power = host.states[host.CFG.roles.processor] || primary;
        const input = host.states[host.CFG.roles.processorInput] || {};
        if (power.state === "on") return (input.state || "on").replace(/\s*\(\d+\)\s*$/, "");
        return power.state || "off";
      }
      if (spec.detail === "avr") return host.avrModeLabel(host.states[host.CFG.roles.avr] || primary);
      if (spec.detail === "media") return host.pillDetail(primary);
      return primary.state;
    }

    function visiblePills() {
      const pills = Array.isArray(host.CFG.pills) ? host.CFG.pills : [];
      const act = host.activityForLabel(host.currentActivity());
      const activityId = act ? act.id : "";
      const seen = new Set();
      const out = [];
      pills.forEach((spec) => {
        const key = spec.exclusive || "";
        if (!key) {
          out.push(spec);
          return;
        }
        if (seen.has(key)) return;
        seen.add(key);
        const group = pills.filter((item) => item.exclusive === key);
        const match = group.find((item) => item.activity && item.activity === activityId);
        out.push(match || group.find((item) => !item.activity) || group[0]);
      });
      return out;
    }

    function pill(id, name, state, detail, mismatch) {
      const warn = state === "warming" || state === "cooling" || state === "unavailable" || state === "unknown";
      const cls = warn ? "warn" : host.isOn(state) ? "on" : "off";
      return `<button type="button" class="pill${mismatch ? " mismatch" : ""}" data-device="${id}" aria-label="${host.esc(name)} details"><span class="name">${host.esc(name)}</span><span class="val"><span class="dot ${cls}"></span>${host.esc(detail || state || "—")}</span><span class="chev" aria-hidden="true">›</span></button>`;
    }

    host.fmtClock = fmtClock;
    host.mediaClock = mediaClock;
    host.artSrc = artSrc;
    host.fillNowPlaying = fillNowPlaying;
    host.tickClocks = tickClocks;
    host.mediaTicking = mediaTicking;
    host.avrAudioInfo = avrAudioInfo;
    host.avrAudioFormat = avrAudioFormat;
    host.avrAudioShort = avrAudioShort;
    host.avrModeLabel = avrModeLabel;
    host.esc = esc;
    host.pretty = pretty;
    host.entityReady = entityReady;
    host.factRow = factRow;
    host.factsBox = factsBox;
    host.chip = chip;
    host.st = st;
    host.sheetSignature = sheetSignature;
    host.sheetContext = sheetContext;
    host.applySheetHeading = applySheetHeading;
    host.renderSheet = renderSheet;
    host.handleSheetButton = handleSheetButton;
    host.openSheet = openSheet;
    host.closeSheet = closeSheet;
    host.pillDetail = pillDetail;
    host.pillText = pillText;
    host.visiblePills = visiblePills;
    host.pill = pill;
  }

  global.TheaterSheets = {};
  global.TheaterSheetsCore = { install };
})(window);
