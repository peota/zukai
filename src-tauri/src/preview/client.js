(function () {
  var KEY = "__zukai_scroll";
  try {
    var saved = sessionStorage.getItem(KEY);
    if (saved) {
      sessionStorage.removeItem(KEY);
      var pos = JSON.parse(saved);
      window.scrollTo(pos[0], pos[1]);
    }
  } catch (e) {}

  try {
    var events = new EventSource("/__zukai/events");
    events.addEventListener("message", function (m) {
      if (m.data !== "reload") return;
      try {
        sessionStorage.setItem(
          KEY,
          JSON.stringify([window.scrollX, window.scrollY]),
        );
      } catch (e) {}
      location.reload();
    });
  } catch (e) {}

  if (window.top === window) return;

  function post(msg) {
    window.parent.postMessage(msg, "*");
  }

  var NAV =
    /^(ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Backspace|Delete|Enter|Tab|Escape|Control|Meta|Shift|Alt|AltGraph)$/;

  window.addEventListener(
    "keydown",
    function (e) {
      if (
        e.key === "AltGraph" ||
        (e.getModifierState && e.getModifierState("AltGraph"))
      )
        return;
      var mod = e.ctrlKey || e.metaKey;
      var k = String(e.key).toLowerCase();
      if (e.key === "F5" || (mod && k === "r")) {
        e.preventDefault();
        location.reload();
        return;
      }
      if (
        mod &&
        ("cxazy".indexOf(k) !== -1 || (k === "v" && !e.shiftKey)) &&
        k.length === 1
      )
        return;
      // Mod+P (Quick Open) falls through to here too: forwarded, so the
      // page never prints. Ctrl+Tab cycles Tabs on every platform.
      if (
        /^F([1-9]|1[0-2])$/.test(e.key) ||
        (mod && !NAV.test(e.key)) ||
        (e.ctrlKey && e.key === "Tab" && !e.altKey && !e.metaKey)
      ) {
        e.preventDefault();
        post({
          zukai: "key",
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
        });
      }
    },
    true,
  );

  window.addEventListener(
    "click",
    function (e) {
      var a = e.target && e.target.closest && e.target.closest("a");
      if (!a || !a.href) return;
      var out = false;
      try {
        out = new URL(a.href, location.href).origin !== location.origin;
      } catch (err) {}
      if (a.target === "_blank" || out) {
        e.preventDefault();
        post({ zukai: "open", url: a.href });
      }
    },
    true,
  );

  window.open = function (url) {
    try {
      post({ zukai: "open", url: new URL(url, location.href).href });
    } catch (e) {}
    return null;
  };
})();
