// Sets the ground before the first paint. It is a file, so the page needs no inline script.
(function () {
  var s = {};
  try {
    s = JSON.parse(localStorage.getItem("monumentum.settings") || "{}");
  } catch (e) {}
  var light = matchMedia("(prefers-color-scheme: light)").matches;
  var ground = s.ground === "basalt" || s.ground === "marble" || s.ground === "slate" ? s.ground : light ? "marble" : "basalt";
  document.documentElement.dataset.ground = ground;
  if (s.scale) document.documentElement.style.setProperty("--k", s.scale);
  if (s.motion === "reduced") document.documentElement.dataset.motion = "reduced";
})();
