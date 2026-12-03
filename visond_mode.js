// browser_visond: how the page changes when data/player.json exists (written by
// ViSoND/webview.py): white background, labels and help for ViSoND data, one unit order,
// breathing drawn as a plain line, and visond_player.js in place of sonify.js. Without that
// file the page is the original viewer, unchanged.
"use strict";

let VISOND = null;   // the contents of data/player.json, or null

const THEMES = {
  dark: { ink: "#e6e9ed", ink2: "#a9b0b8", ink3: "#6c747d", pop: "#2f3842", strong: "#ffffff",
          hoverLine: "rgba(255,255,255,0.45)", head: "rgba(255,255,255,0.9)",
          burst: "#e05ad0", tonic: "#5ad05a", chip: "#3a424b" },
  light: { ink: "#16191d", ink2: "#3f4650", ink3: "#7a828b", pop: "#c9d2da", strong: "#000000",
           hoverLine: "rgba(0,0,0,0.35)", head: "rgba(0,0,0,0.85)",
           burst: "#b000a0", tonic: "#00802a", chip: "#c4cad1" },
};
let THEME = THEMES.dark;

const VisondMode = {
  // the breathing signal: a line in ViSoND's sniff color, no shading, no zero line
  TRACE_STYLE: { bg: "#ffffff", line: "#7C3AED", zero: null, band: "rgba(124,58,237,0.25)",
                 border: "#d5d9de" },

  enter(json) {
    if (json.format !== "browser_visond-1") throw new Error("unknown player.json format " + json.format);
    VISOND = json;
    THEME = THEMES.light;
    document.body.classList.add("visond");
    TOP = 12;      // no overview strip above the plot (viewer.js)
  },

  // the view the page opens on, unless the address says otherwise
  defaults(state) {
    state.ymode = "visond";
    // The color map: Matt's "peacock" (2026-12-02: "use attached colormap instead of grayscale"),
    // white at the lowest value to black at the highest. A session exported before it was added
    // has the earlier "grayscale", or "ropa".
    const cmap = ["peacock", "grayscale", "ropa"].find((n) => meta.colormaps[n]);
    state.abs.cmap = cmap;
    state.norm.cmap = cmap;
    // Each row scaled between its own 5th and 95th percentile of firing rate, 0 to 1 on a linear
    // scale (Matt, 2026-12-02), when the session carries the percentiles.
    if (meta.rows.rate_p05) {
      state.pct = { vmin: 0, vmax: 1, cmap };
      state.mode = "pct";
    }
  },

  // after the original controls are set up
  apply() {
    document.title = VISOND.title;
    document.getElementById("title").textContent = VISOND.title;
    if (state.pct) {
      const sel = document.getElementById("mode"), o = document.createElement("option");
      o.value = "pct"; o.textContent = "Per unit, 5th to 95th percentile";
      sel.insertBefore(o, sel.firstChild);
    }
    for (const o of [...document.querySelectorAll("#ymode option")]) if (o.value !== "visond") o.remove();
    const all = document.getElementById("allN");
    all.textContent = "All units"; all.title = "Show all units, keep time window (A)";
    document.getElementById("reset").title = "Whole session, all units (R)";
    document.getElementById("help").innerHTML = VisondMode.HELP;
    // The menu bar wraps (see index.html): whenever its height changes, the plot area starts under it.
    const bar = document.getElementById("bar");
    new ResizeObserver(() => {
      document.documentElement.style.setProperty("--barh", bar.offsetHeight + "px");
      computeLayout(); requestRender();
    }).observe(bar);
  },

  HELP: `
  <b>Zoom time:</b> mouse wheel over the raster or the time axis. On a trackpad: two-finger
  vertical scroll, or pinch.<br>
  <b>Zoom units:</b> Shift + wheel, or wheel over the axis on the left.<br>
  <b>Pan:</b> drag. Arrow keys also pan; so does a sideways two-finger swipe.<br>
  <b>Box zoom:</b> Ctrl + drag, ⌘ + drag on a Mac, or right-drag.<br>
  <b>Click a spot</b> to see the time, the unit's number, its track, its average firing rate and
  its 5th and 95th percentile rates (Esc clears), or hold Option to have it follow the pointer.<br>
  <b>Keys:</b> R reset, A all units, W whole session, + / − zoom time, S or space play and stop.<br><br>
  <b>Play:</b> the picture scrolls under a line, and each spike crossing the line plays one note.
  <b>Speed</b>, next to Play, is how fast it goes compared with real time, and does not change
  with zoom. Units that fire alike share a note; <b>Notes</b> (in <b>Sound settings</b>) sets how
  many notes the units are shared among, and a unit higher on the picture is never lower in pitch.
  Each track has its own instrument. Each inhalation plays one drum note, higher for faster
  sniffing. All spikes sound, whichever the picture shows.<br><br>
  <b>Video</b> (when the session has one): above the lanes, across the window, at its own shape. It
  shows the frame at the time under the pointer when the pointer is over the lanes or the units,
  otherwise at the middle of the view; while playing it follows the playhead at the Speed you chose.
  Drag the bar under it to change its height (double-click: back).<br><br>
  <b>Colors:</b> <b>Color by</b> chooses how a cell is colored. <i>Per unit, 5th to 95th
  percentile</i> (the opening choice) scales each unit's own firing rate, so that its 5th
  percentile is 0 (the lightest color) and its 95th is 1 (the darkest), cut to 0 and 1; the
  percentiles are taken over the whole session in 1 s bins, empty bins included. A cell that
  covers several units shows the mean of their scaled rates. Cells wider than 1 s average the
  rate, so they rarely reach 0 or 1; cells narrower than 1 s often pass the 95th percentile and
  show 1. The other choices show the firing rate itself (the mean of the units and the time the
  cell covers, on a log scale). The color range changes the picture only, and the <b>Map</b> menu
  has other colors. <b>Spikes</b> chooses all spikes, tonic or burst
  spikes, burst onsets, or burst and tonic together; a burst is a run of at least K spikes of one
  unit with every interval at most M ms, after at least S ms without a spike.<br><br>
  <b>Lanes</b> above the units, from the top. <b>Sniff signal (au)</b> is the recorded signal as a
  line, its lowest value at the bottom and its highest at the top, in arbitrary units; it makes
  no sound. <b>Sniffs per s</b> is the sniff track of the midimatrix: one mark for each inhalation, at
  its time, in the row of its sniff rate (24 rows, each a range of rates from 1.75 to 14 Hz, the
  fastest sniffing on top; the lowest and highest rows also take rates below and above that
  range). A mark means at least one inhalation in that row in that screen column; zoomed in, each
  mark is one inhalation. Point at it to read the rate range, the note it plays and its time.
  The Spikes menu does not change the lanes. Drag the bar under the lanes to resize them;
  right-click a lane to hide it.<br>
  The view and the sound settings are saved in the address, so they can be bookmarked.`,
};
