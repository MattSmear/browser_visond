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
  },

  // the view the page opens on, unless the address says otherwise
  defaults(state) {
    state.ymode = "visond";
    // grayscale: white for no spikes, black for the highest rate. Ropa (white to gold) is still
    // in the Map menu, but a single spike, which gets the top color, is hard to see in gold on white.
    const cmap = meta.colormaps.grayscale ? "grayscale" : "ropa";    // a session exported before the grayscale map was added has none
    state.abs.cmap = cmap;
    state.norm.cmap = cmap;
  },

  // after the original controls are set up
  apply() {
    document.title = VISOND.title;
    document.getElementById("title").textContent = VISOND.title;
    for (const o of [...document.querySelectorAll("#ymode option")]) if (o.value !== "visond") o.remove();
    const all = document.getElementById("allN");
    all.textContent = "All units"; all.title = "Show all units, keep time window (A)";
    document.getElementById("reset").title = "Whole session, all units (R)";
    document.getElementById("help").innerHTML = VisondMode.HELP;
  },

  HELP: `
  <b>Zoom time:</b> mouse wheel over the raster or the time axis. On a trackpad: two-finger
  vertical scroll, or pinch.<br>
  <b>Zoom units:</b> Shift + wheel, or wheel over the axis on the left.<br>
  <b>Pan:</b> drag. Arrow keys also pan; so does a sideways two-finger swipe.<br>
  <b>Box zoom:</b> Ctrl + drag, ⌘ + drag on a Mac, or right-drag.<br>
  <b>Jump:</b> click or drag in the strip at the top.<br>
  <b>Click a spot</b> to see the time, the unit's number, its track and its average firing rate
  (Esc clears), or hold Option to have it follow the pointer.<br>
  <b>Keys:</b> R reset, A all units, W whole session, + / − zoom time, S or space play and stop.<br><br>
  <b>Play:</b> the picture scrolls under a line, and each spike crossing the line plays one note.
  <b>Speed</b>, next to Play, is how fast it goes compared with real time, and does not change
  with zoom. Units that fire alike share a note; <b>Notes</b> (in <b>Sound settings</b>) sets how
  many notes the units are shared among, and a unit higher on the picture is never lower in pitch.
  Each track has its own instrument. Each inhalation plays one drum note, higher for faster
  sniffing. All spikes sound, whichever the picture shows.<br><br>
  <b>Colors:</b> each cell is the mean firing rate of the units and the time it covers: in
  grayscale, white is none and black is the highest rate. The color range changes the picture
  only, and the <b>Map</b> menu has other colors. <b>Spikes</b> chooses all spikes, tonic or burst
  spikes, burst onsets, or burst and tonic together; a burst is a run of at least K spikes of one
  unit with every interval at most M ms, after at least S ms without a spike.<br><br>
  <b>Lanes</b> above the units, from the top. <b>Breathing</b> is the recorded signal as a line,
  its lowest value at the bottom and its highest at the top; it makes no sound.
  <b>Sniff inhalations</b> is the sniff track of the midimatrix: one mark for each inhalation, at
  its time, in the row of its sniff rate (24 rows, each a range of rates from 1.75 to 14 Hz, the
  fastest sniffing on top; the lowest and highest rows also take rates below and above that
  range). A mark means at least one inhalation in that row in that screen column; zoomed in, each
  mark is one inhalation. Point at it to read the rate range, the note it plays and its time.
  The Spikes menu does not change the lanes. Drag the bar under the lanes to resize them;
  right-click a lane to hide it.<br>
  The view and the sound settings are saved in the address, so they can be bookmarked.`,
};
