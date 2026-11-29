(function (global) {
  function install(host) {
    function currentActivity() {
      return (host.states[host.CFG.helpers.activity] || {}).state || "Idle";
    }

    function runningScriptKey() {
      return host.SCRIPT_KEYS.find((key) => {
        const st = host.states[host.CFG.scripts[key]];
        return st && st.state === "on";
      }) || null;
    }

    function specOk(st, spec) {
      const state = String((st && st.state) || "");
      const attrs = (st && st.attributes) || {};
      if (spec.state && state !== spec.state) return false;
      if (spec.state_in && spec.state_in.indexOf(state) < 0) return false;
      if (spec.not_state && spec.not_state.some((s) => s.toLowerCase() === state.toLowerCase())) return false;
      if (spec.attr) {
        for (const [k, v] of Object.entries(spec.attr)) {
          if (attrs[k] !== v) return false;
        }
      }
      if (spec.source_contains && String(attrs.source || "").indexOf(spec.source_contains) < 0) return false;
      return true;
    }

    function contractFor() {
      if (host.startKey === "shutdown" || host.runningScriptKey() === "shutdown") return host.CONTRACTS.Idle || null;
      return host.CONTRACTS[host.currentActivity()] || null;
    }

    function unmet(bucket) {
      const c = host.contractFor();
      if (!c) return [];
      return (c[bucket] || []).filter((spec) => {
        const entity = host.CFG.roles[spec.role];
        if (!entity) return false;
        return !host.specOk(host.states[entity] || {}, spec);
      });
    }

    function isSettling() {
      if (!host.settleUntil || Date.now() > host.settleUntil) return false;
      const err = ((host.states[host.CFG.helpers.error] || {}).state || "").trim();
      if (err) return false;
      return host.unmet("required").length > 0;
    }

    function isStarting() {
      if (host.contractFor() && host.unmet("required").length === 0) return false;
      if (host.startKey && Date.now() - host.startAt < 2500) return true;
      if (host.isSettling()) return true;
      return !!(host.runningScriptKey() && host.unmet("required").length);
    }

    function startingKey() {
      const run = host.runningScriptKey();
      if (run) return run;
      if (host.startKey) return host.startKey;
      if (host.isSettling()) {
        const a = host.currentActivity();
        const act = host.activityForLabel(a);
        if (act) return act.id;
        if (a === "Idle") return "shutdown";
      }
      return null;
    }

    function displayedActivity() {
      const key = host.startingKey();
      if (key === "shutdown") {
        if (!host.unmet("required").length) return "Idle";
        return "Shutting down";
      }
      if (key === "resync") return host.currentActivity() === "Idle" ? "Resync" : host.currentActivity();
      if (key && host.ACTIVITY_LABEL[key]) return host.ACTIVITY_LABEL[key];
      return host.currentActivity();
    }

    function progressCopy(key) {
      const jvc = (host.states[host.CFG.roles.display] || {}).state || "";
      const lumagen = (host.states[host.CFG.roles.processor] || {}).state || "";
      const avr = (host.states[host.CFG.roles.avr] || {}).state || "";
      const disc = (host.states[host.CFG.roles.bluray] || {}).state || "";
      const xbox = (host.states[host.CFG.roles.xbox] || {}).state || "";
      const atv = host.CFG.roles.appletv ? ((host.states[host.CFG.roles.appletv] || {}).state || "") : "";
      if (key === "shutdown") {
        if (jvc === "cooling") return ["Shutting down", "Projector cooling"];
        return ["Shutting down", "Powering devices off"];
      }
      if (key === "resync") return ["Resyncing", "Re-applying the last activity"];
      const title = "Starting " + (host.ACTIVITY_LABEL[key] || "activity");
      if (jvc !== "on" && jvc !== "warming") return [title, "Powering projector"];
      if (host.CFG.roles.processor && lumagen !== "on") return [title, "Powering processor"];
      if (!host.isAvrOn(avr)) return [title, "Powering receiver"];
      if (key === "play_xbox" && !host.isOn(xbox)) return [title, "Waking Xbox"];
      if (key === "watch_bluray" && !host.isOn(disc)) return [title, "Powering disc player"];
      if (key === "watch_streaming" && host.CFG.roles.appletv && !host.isOn(atv)) return [title, "Waking Apple TV"];
      if (jvc === "warming") return [title, "Projector warming"];
      const waiting = host.unmet("required")[0];
      if (waiting) {
        const labels = {
          display: "projector",
          processor: "processor",
          processorInput: "Lumagen input",
          processorMemory: "Lumagen memory",
          avr: "receiver",
          bluray: "disc player",
          xbox: "Xbox",
          appletv: "Apple TV",
        };
        return [title, "Waiting for " + (labels[waiting.role] || waiting.role)];
      }
      return [title, "Setting inputs"];
    }

    host.currentActivity = currentActivity;
    host.runningScriptKey = runningScriptKey;
    host.specOk = specOk;
    host.contractFor = contractFor;
    host.unmet = unmet;
    host.isSettling = isSettling;
    host.isStarting = isStarting;
    host.startingKey = startingKey;
    host.displayedActivity = displayedActivity;
    host.progressCopy = progressCopy;
  }

  global.TheaterContracts = { install };
})(window);
