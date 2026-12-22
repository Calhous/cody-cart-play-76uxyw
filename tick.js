// A steady clock for boot.js. It lives in a worker because browsers slow a hidden page's own timers down.
setInterval(function () { postMessage(0); }, 50);
