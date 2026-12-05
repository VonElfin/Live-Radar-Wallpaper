var CONFIG = {
  latitude: -22.908,
  longitude: -43.196,
  radius: 400,
  sourcemode: 0,

  hud: true,
  clock: true,
  usesystemtime: true,
  format24h: true,
  utcoffset: 0,

  minalt: 0,
  maxalt: 50000,
  minspeed: 0,
  maxspeed: 1300,
  flighttype: 0,

  radarspeed: 25,
  revealmode: 1,
  blippersist: 100,
  labelmode: 2,
  showvectors: true,
  showrings: true,
  showmap: true,
  maplabels: true,
  lockmap: false,
  maptheme: 0,
  mapbrightness: 100,
  crtscanlines: true,

  autozoom: true,
  zoomoffset: 0,
  uiscale: 100,
  bottommargin: 60,
  showbuttons: true
};

var INT_KEYS = {
  utcoffset: 1, minalt: 1, maxalt: 1, minspeed: 1, maxspeed: 1,
  radius: 1, radarspeed: 1, zoomoffset: 1, uiscale: 1, bottommargin: 1,
  labelmode: 1, revealmode: 1, blippersist: 1, sourcemode: 1, flighttype: 1,
  maptheme: 1, mapbrightness: 1
};

var CONFIG_LISTENERS = {};
function onConfigChange(key, fn) {
  (CONFIG_LISTENERS[key] = CONFIG_LISTENERS[key] || []).push(fn);
}
function fireConfigChange(key) {
  (CONFIG_LISTENERS[key] || []).forEach(function (fn) { fn(CONFIG[key]); });
}

var DEFAULTS = JSON.parse(JSON.stringify(CONFIG));
var RANGES = { latitude: [-90, 90], longitude: [-180, 180] };

// Wallpaper Engine sometimes skips applyUserProperties after sleep/boot, or
// replays the project.json defaults, so keep our own copy of what was applied.
var STORAGE_KEY = 'liveradar.props.v1';
var SAVED = loadSaved();
var firstApply = true;

function loadSaved() {
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch (e) {}
  Object.keys(saved).forEach(function (key) {
    if (key in CONFIG && typeof saved[key] === typeof CONFIG[key]) CONFIG[key] = saved[key];
    else delete saved[key];
  });
  return saved;
}

function persist(key, val) {
  SAVED[key] = val;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(SAVED)); } catch (e) {}
}

function configWarn(msg) {
  (CONFIG_LISTENERS.__warn || []).forEach(function (fn) { fn(msg); });
}

// Accepts what people actually paste into the coordinate boxes:
//   "41.59", "-93.62", "−93.62" (Unicode minus, as copied from Wikipedia),
//   "41,59" (decimal comma), "93.62 W", "N41.59", "41°35'12\"N",
//   and a whole "41.59, -93.62" pair pasted into one box.
// Returns a list of { value, axis }; axis comes from an N/S/E/W letter, else null.
var COORD_BODY = '[-+]?\\s*\\d+(?:\\.\\d+)?\\s*(?:[°º˚]|DEG\\b)?\\s*(?:\\d+(?:\\.\\d+)?\\s*[\'′’]\\s*)?(?:\\d+(?:\\.\\d+)?\\s*(?:["″”]|\'\'|′′)\\s*)?';
var COORD_PREFIX_RE = new RegExp('([NSEW])\\s*(' + COORD_BODY + ')', 'g');
var COORD_RE = /()([-+]?)\s*(\d+(?:\.\d+)?)\s*(?:[°º˚]|DEG\b)?\s*(?:(\d+(?:\.\d+)?)\s*['′’]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:["″”]|''|′′)\s*)?([NSEW](?![A-Z]))?/g;

function parseCoordText(raw) {
  var s = String(raw).toUpperCase()
    .replace(/[−‐-―﹣－]/g, '-')
    .replace(/(\d),(\d)/g, '$1.$2')
    .trim();
  // "N41.5 W93.6" style: move each hemisphere letter after its number.
  if (/^[NSEW]\s*[-+]?\d/.test(s)) s = s.replace(COORD_PREFIX_RE, '$2$1 ');
  var out = [];
  var m;
  COORD_RE.lastIndex = 0;
  while ((m = COORD_RE.exec(s)) !== null) {
    if (m[3] === undefined) { COORD_RE.lastIndex++; continue; }
    var v = parseFloat(m[3]);
    if (m[4]) v += parseFloat(m[4]) / 60;
    if (m[5]) v += parseFloat(m[5]) / 3600;
    var hemi = m[1] || m[6] || '';
    if (m[2] === '-' || hemi === 'S' || hemi === 'W') v = -v;
    var axis = (hemi === 'N' || hemi === 'S') ? 'latitude'
      : (hemi === 'E' || hemi === 'W') ? 'longitude' : null;
    out.push({ value: v, axis: axis });
  }
  return out;
}

// Returns { latitude?, longitude? } read from one box, plus whether it held a pair.
function coordValues(key, raw) {
  var found = parseCoordText(raw);
  if (!found.length) return null;
  var vals = {};
  if (found.length >= 2) {
    var a = found[0].axis || (found[1].axis === 'latitude' ? 'longitude' : 'latitude');
    vals[a] = found[0].value;
    vals[found[1].axis && found[1].axis !== a ? found[1].axis
      : (a === 'latitude' ? 'longitude' : 'latitude')] = found[1].value;
    return { vals: vals, pair: true };
  }
  vals[found[0].axis || key] = found[0].value;
  return { vals: vals, pair: false };
}

function setValue(key, val, isStartup) {
  if (RANGES[key] && (val < RANGES[key][0] || val > RANGES[key][1])) {
    configWarn('INVALID ' + key.toUpperCase() + ' ' + (+val.toFixed(4)));
    return;
  }
  if (isStartup && RANGES[key] && val === DEFAULTS[key] &&
      key in SAVED && SAVED[key] !== val) return;

  persist(key, val);
  if (CONFIG[key] === val) return;
  CONFIG[key] = val;
  fireConfigChange(key);
}

// Text boxes report every keystroke; wait until typing settles so half-typed
// values ("-", "4", "41.") are never applied or saved.
var COORD_DEBOUNCE = 900;
var coordPending = {};
var coordStartup = false;
var coordTimer = null;

function flushCoords() {
  clearTimeout(coordTimer);
  coordTimer = null;
  var pending = coordPending, isStartup = coordStartup;
  coordPending = {};
  coordStartup = false;

  var parsed = Object.keys(pending).map(function (key) {
    var raw = pending[key];
    var res = coordValues(key, raw);
    if (!res && String(raw).trim() !== '') {
      configWarn('CAN\'T READ ' + key.toUpperCase() + ' "' + raw + '"');
    }
    return res;
  }).filter(Boolean);

  // A pasted pair wins over the single value sitting in the other box.
  var out = {};
  parsed.filter(function (r) { return !r.pair; })
    .concat(parsed.filter(function (r) { return r.pair; }))
    .forEach(function (r) {
      Object.keys(r.vals).forEach(function (k) { out[k] = r.vals[k]; });
    });
  Object.keys(out).forEach(function (k) { setValue(k, out[k], isStartup); });
}

function applyProps(properties, isStartup) {
  var sawCoord = false;
  Object.keys(properties).forEach(function (key) {
    if (!(key in CONFIG)) return;
    var prop = properties[key];
    if (!prop || prop.value === undefined) return;
    var raw = prop.value;

    if (RANGES[key]) {
      coordPending[key] = raw;
      coordStartup = coordStartup || isStartup;
      sawCoord = true;
      return;
    }

    var val;
    if (typeof CONFIG[key] === 'boolean') {
      val = (raw === true || raw === 'true' || raw === 1 || raw === '1');
    } else {
      val = parseFloat(String(raw).replace(',', '.'));
      if (!isFinite(val)) return;
      if (INT_KEYS[key]) val = Math.round(val);
    }
    setValue(key, val, isStartup);
  });

  if (!sawCoord) return;
  if (isStartup) flushCoords();
  else {
    clearTimeout(coordTimer);
    coordTimer = setTimeout(flushCoords, COORD_DEBOUNCE);
  }
}

window.wallpaperPropertyListener = {
  applyUserProperties: function (properties) {
    applyProps(properties, firstApply);
    firstApply = false;
  }
};
