// Starts the game. Kept in its own file because Discord's page rules refuse scripts written inside the page.
//
// Opened from the friend link, this only loads the Unity build.
// Opened as a Discord Activity (the page is then served from <app id>.discordsays.com), it also:
//   1. tells Discord the activity is ready, so Discord takes its loading screen away;
//   2. sends every call to Unity's servers through Discord's proxy, the only way out of an activity.
// The proxy routes are the URL Mappings of the Discord app; they are listed in NETWORKING.md.
(function () {
  var canvas = document.querySelector("#unity-canvas");
  var problem = document.querySelector("#problem");
  var inDiscord = /\.discordsays\.com$/.test(location.hostname);
  var query = new URLSearchParams(location.search);

  function showBanner(message, type) {
    if (type !== "error") return;
    problem.textContent = message;
    problem.style.display = "block";
  }

  // ---- Running in the background ---------------------------------------------------------------

  // A browser stops drawing a page nobody can see, and the game runs on those drawing calls. One of the
  // players is the host, so if they looked at another window everyone would be thrown out of the race after
  // half a minute. When the drawing calls stop coming, a clock in a worker (which browsers leave alone)
  // keeps the game going at a slower pace.
  function keepTicking() {
    var ask = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
    var waiting = new Map(), next = 1, asleep = false;
    window.requestAnimationFrame = function (run) {
      var id = next++, item = { run: run, at: performance.now(), frame: 0 };
      waiting.set(id, item);
      item.frame = ask(function (now) {
        if (!waiting.delete(id)) return;
        asleep = false;
        run(now);
      });
      return id;
    };
    window.cancelAnimationFrame = function (id) {
      var item = waiting.get(id);
      if (item) { waiting.delete(id); cancel(item.frame); }
    };
    function tick() {
      var now = performance.now(), patience = asleep || document.hidden ? 40 : 250, late = [];
      waiting.forEach(function (item, id) { if (now - item.at >= patience) late.push(id); });
      late.forEach(function (id) {
        var item = waiting.get(id);
        if (!item) return;
        waiting.delete(id);
        cancel(item.frame);
        asleep = true;
        try { item.run(now); } catch (e) { console.error(e); }
      });
    }
    try {
      var clock = new Worker("tick.js");
      clock.onmessage = tick;
      clock.onerror = function () { console.warn("[boot] no background clock"); };
    } catch (e) { console.warn("[boot] no background clock: " + e.message); }
    // In case workers are not allowed: once a second is slow, but enough to keep the connection.
    setInterval(tick, 500);
  }
  if (window.Worker && window.Map) keepTicking();

  // ---- Discord's proxy -------------------------------------------------------------------------

  // Where a Unity server's address lives behind the proxy, or null when it is not one we route.
  function proxyPath(url) {
    var host = url.hostname, match;
    if ((match = host.match(/^([\w-]+)\.services\.api\.unity\.com$/))) return "/.proxy/unity/" + match[1];
    if (host === "wire.unity3d.com") return "/.proxy/wire";
    if ((match = host.match(/^([\w-]+)\.([\w-]+)\.relay\.lgp\.unity3d\.com$/)))
      return "/.proxy/relay/" + match[1] + "/" + match[2] + "/" + (url.port || "443");
    return null;
  }

  var seenHosts = {};
  function reroute(address, rewrite) {
    var url;
    try { url = new URL(String(address), location.href); } catch (e) { return address; }
    if (url.host === location.host || !/^(https?|wss?):$/.test(url.protocol)) return address;
    var path = proxyPath(url);
    if (!seenHosts[url.host]) {
      seenHosts[url.host] = true;
      console.log("[net] " + url.protocol + "//" + url.host + (path ? " -> " + path : " (no route)"));
    }
    if (!rewrite || path === null) return address;
    var scheme = /^ws/.test(url.protocol) ? "wss:" : "https:";
    return scheme + "//" + location.host + path + url.pathname + url.search;
  }

  function patchNetwork(rewrite) {
    var fetchWas = window.fetch;
    window.fetch = function (input, init) {
      if (typeof Request !== "undefined" && input instanceof Request) {
        var to = reroute(input.url, rewrite);
        if (to !== input.url) input = new Request(to, input);
        return fetchWas.call(this, input, init);
      }
      return fetchWas.call(this, reroute(input, rewrite), init);
    };

    var openWas = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, address) {
      var args = Array.prototype.slice.call(arguments);
      args[1] = reroute(address, rewrite);
      return openWas.apply(this, args);
    };

    var SocketWas = window.WebSocket;
    function Socket(address, protocols) {
      var to = reroute(address, rewrite);
      return protocols === undefined ? new SocketWas(to) : new SocketWas(to, protocols);
    }
    Socket.prototype = SocketWas.prototype;
    Socket.CONNECTING = 0; Socket.OPEN = 1; Socket.CLOSING = 2; Socket.CLOSED = 3;
    window.WebSocket = Socket;
  }

  // ---- Discord's handshake ---------------------------------------------------------------------

  // A small box for what went wrong inside Discord, where there is no console to look at.
  var noteBox = null, noted = {};
  function note(text) {
    if (noted[text]) return;
    noted[text] = true;
    console.warn("[discord] " + text);
    if (!noteBox) {
      noteBox = document.createElement("div");
      noteBox.style.cssText = "position:fixed;left:8px;bottom:8px;max-width:70vw;padding:8px 10px;border-radius:6px;" +
        "background:rgba(0,0,0,0.78);color:#ffd27a;font:12px/1.4 monospace;white-space:pre-wrap;z-index:10;pointer-events:none";
      document.body.appendChild(noteBox);
    }
    noteBox.textContent += (noteBox.textContent ? "\n" : "") + text;
  }

  // Questions to Discord's app, answered by messages that carry the same number back.
  var asked = {}, askDiscord = null;
  function ask(cmd, args, seconds) {
    return new Promise(function (resolve, reject) {
      if (!askDiscord) { reject(new Error("not inside Discord")); return; }
      var nonce = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
      var timer = setTimeout(function () { delete asked[nonce]; reject(new Error(cmd + " got no answer")); }, (seconds || 15) * 1000);
      asked[nonce] = function (data) {
        clearTimeout(timer);
        delete asked[nonce];
        if (data.evt === "ERROR") reject(new Error(cmd + ": " + ((data.data && (data.data.message || data.data.code)) || "refused")));
        else resolve(data.data || {});
      };
      askDiscord([1, { cmd: cmd, args: args || {}, nonce: nonce }]);
    });
  }

  function plain(user) {
    return { id: String(user.id || ""), name: user.global_name || user.username || "", avatar: user.avatar || "" };
  }

  // Who is playing? With the player's permission Discord says so itself. If that fails, the people in the
  // activity are listed, which needs no permission, and the player points at their own name.
  function base64url(bytes) {
    return btoa(String.fromCharCode.apply(null, bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  async function whoAmI() {
    var clientId = location.hostname.split(".")[0];
    var verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
    var challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    // The player may take their time over Discord's permission window.
    var permit = await ask("AUTHORIZE", { client_id: clientId, response_type: "code", state: "", prompt: "none",
      scope: ["identify"], code_challenge: challenge, code_challenge_method: "S256" }, 120);
    var answer = await fetch("https://discord.com/api/oauth2/token", { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, grant_type: "authorization_code", code: permit.code, code_verifier: verifier }) });
    var token = await answer.json();
    if (!token.access_token) throw new Error("sign-in: " + (token.error_description || token.error || answer.status));
    var me = await (await fetch("https://discord.com/api/v10/users/@me", { headers: { Authorization: "Bearer " + token.access_token } })).json();
    if (!me.id) throw new Error("sign-in: no user");
    return plain(me);
  }

  window.codyCart = {
    inDiscord: inDiscord,
    me: function (done) {
      whoAmI().then(function (me) { done({ me: me, people: [] }); }, function (why) {
        console.warn("[discord] " + why.message);
        ask("GET_ACTIVITY_INSTANCE_CONNECTED_PARTICIPANTS", {}, 10).then(function (list) {
          done({ why: why.message, people: (list.participants || []).map(plain) });
        }, function (why2) { done({ why: why.message + "; " + why2.message, people: [] }); });
      });
    },
  };

  function greetDiscord() {
    var clientId = location.hostname.split(".")[0];
    var frameId = query.get("frame_id");
    if (!frameId) { note("Opened on Discord's address but not from inside Discord."); return; }

    var from = ["https://discord.com", "https://discordapp.com", "https://ptb.discord.com", "https://ptb.discordapp.com",
      "https://canary.discord.com", "https://canary.discordapp.com", "null", location.origin];
    var ready = false;
    window.addEventListener("message", function (event) {
      if (from.indexOf(event.origin) < 0 || !Array.isArray(event.data)) return;
      var opcode = event.data[0], data = event.data[1] || {};
      if (opcode === 1 && data.nonce && asked[data.nonce]) { asked[data.nonce](data); return; }
      if (opcode === 1 && data.cmd === "DISPATCH" && data.evt === "READY") { ready = true; console.log("[discord] ready"); }
      if (opcode === 2) note("Discord closed the activity: " + (data.message || data.code || ""));
    });

    var target = window.parent.opener || window.parent;
    var hello = { v: 1, encoding: "json", client_id: clientId, frame_id: frameId };
    // Discord's own SDK names its version to the desktop app; say the same, as the version this was written against.
    if (query.get("platform") === "desktop") hello.sdk_version = "2.5.0";
    target.postMessage([0, hello], document.referrer || "*");
    askDiscord = function (message) { target.postMessage(message, document.referrer || "*"); };
    setTimeout(function () { if (!ready) note("Discord has not answered the hello after 15 seconds."); }, 15000);
  }

  if (inDiscord) {
    document.addEventListener("securitypolicyviolation", function (event) {
      note("Blocked: " + event.blockedURI);
    });
    patchNetwork(true);
    greetDiscord();
  } else if (query.has("netlog")) {
    patchNetwork(false);   // for development: lists in the console every server the game talks to
  }

  // ---- The Unity build -------------------------------------------------------------------------

  var names = canvas.dataset;
  var config = {
    arguments: [],
    dataUrl: "Build/" + names.data,
    frameworkUrl: "Build/" + names.framework,
    codeUrl: "Build/" + names.code,
    streamingAssetsUrl: "StreamingAssets",
    companyName: names.company,
    productName: names.product,
    productVersion: names.version,
    showBanner: showBanner,
  };
  var script = document.createElement("script");
  script.src = "Build/" + names.loader;
  script.onload = function () {
    createUnityInstance(canvas, config, function (progress) {
      document.querySelector("#bar-fill").style.width = Math.round(100 * progress) + "%";
    }).then(function () {
      document.querySelector("#loading").style.display = "none";
      canvas.focus();
    }).catch(function (message) {
      showBanner("The game could not start: " + message, "error");
    });
  };
  document.body.appendChild(script);
})();
