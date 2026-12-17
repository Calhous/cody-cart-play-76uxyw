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
      if (opcode === 1 && data.cmd === "DISPATCH" && data.evt === "READY") { ready = true; console.log("[discord] ready"); }
      if (opcode === 2) note("Discord closed the activity: " + (data.message || data.code || ""));
    });

    var target = window.parent.opener || window.parent;
    var hello = { v: 1, encoding: "json", client_id: clientId, frame_id: frameId };
    // Discord's own SDK names its version to the desktop app; say the same, as the version this was written against.
    if (query.get("platform") === "desktop") hello.sdk_version = "2.5.0";
    target.postMessage([0, hello], document.referrer || "*");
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
