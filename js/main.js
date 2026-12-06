// Boot, game loop, camera, HUD and menus.

import { Game, KITS } from './game.js';
import { createRenderer } from './render.js';
import { W, H, CY, POST_HI, Z2Y } from './court.js';
import * as T from './toon.js';
import { Input } from './input.js';
import { Sound } from './audio.js';
import { POWERS_ENABLED, ENERGY_MAX } from './powers.js';
import { PROFILES, TEMPLATES, profileById, drawPortrait, kidHero, partyOf, drawParty } from './heroes.js';
import { TVCam, makeFloor, renderTV } from './tv.js';
import { ALL_TEAMS, HORNETS, CLUBS, teamById, opponentsOf, matchKits } from './clubs.js';
import { newCup, recordRound, table as cupTable, isDone as cupDone, opponentNow } from './cup.js';

const $ = (s) => document.querySelector(s);
const STEP = 1 / 60;

// Saved choices (key handball8; older handball7 data is carried over once).
const settings = {
  difficulty: 'normal', half: '300', rules: 'arcade', sound: true, music: true, view: 'top',
  team: 'hornets', players: ['eitan', 'emma', 'eyal', 'rafael', 'roy', 'cohen', 'eliya'], opponent: null, oppKid: null, played: false,
};
try {
  const saved = localStorage.getItem('handball8');
  if (saved) Object.assign(settings, JSON.parse(saved));
  else {
    const old = JSON.parse(localStorage.getItem('handball7') || '{}');
    for (const k of ['difficulty', 'half', 'rules', 'sound', 'music', 'view']) if (k in old) settings[k] = old[k];
    if (old.hero) settings.players = [old.hero];
    if (old.myClub) settings.team = old.myClub;
    if (old.rivalClub) settings.opponent = old.rivalClub;
  }
} catch {}
const save = () => { try { localStorage.setItem('handball8', JSON.stringify(settings)); } catch {} };
// A kid who is new to the game (like רוי) joins the team once, so "שחקו שוב" brings them in too.
// `known` remembers which kids this phone has seen; older saves knew the first four.
{
  const known = Array.isArray(settings.known) ? settings.known : ['eitan', 'emma', 'eyal', 'rafael'];
  const fresh = PROFILES.map((p) => p.id).filter((k) => !known.includes(k));
  if (Array.isArray(settings.players)) for (const k of fresh) if (!settings.players.includes(k)) settings.players.push(k);
  settings.known = PROFILES.map((p) => p.id);
  if (fresh.length) save();
}

let R = null;
let game = null;
let mode = 'menu';           // menu | pick | cup | play | paused | break
const inMenus = () => mode === 'menu' || mode === 'pick' || mode === 'cup';
let acc = 0, last = 0, now = 0;
let excite = 0;
const cam = { x: W / 2, y: H / 2, ppm: 20 };
// Views: 'top' (camera above the court) and 'tv' (TV camera like FIFA)
const VIEWS = ['top', 'tv'];
const VIEW_NAMES = { top: 'מלמעלה', tv: 'טלוויזיה' };
const tvCam = new TVCam();
let floorReady = false;
const isTV = () => settings.view === 'tv';
const input = new Input($('#touch'));
const sound = new Sound();
sound.muted = !settings.sound;
sound.musicOn = settings.music !== false;

// ------------------------------------------------------------------ setup
async function boot() {
  R = createRenderer($('#game'));
  $('#gfx').textContent = R.kind === 'WebGL 2' ? 'WebGL 2' : 'Canvas 2D (אין WebGL 2 במכשיר הזה)';
  blockPageZoom();
  resize();
  addEventListener('resize', resize);
  addEventListener('orientationchange', () => setTimeout(resize, 200));
  startDemo();
  bindUI();
  buildPick();
  requestAnimationFrame(frame);
  setInterval(checkVersion, 60000);
  if ('serviceWorker' in navigator && location.protocol === 'https:' && window.top === window) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

// Sharp on every phone (up to 3x pixels) but capped so big screens stay fast.
function pixelRatio() {
  const d = Math.min(window.devicePixelRatio || 1, 3), px = innerWidth * innerHeight;
  return Math.max(1, Math.min(d, Math.sqrt(4.5e6 / px)));
}

// Stop the phone browser from zooming the page (pinch or double-tap): the game sets its own zoom.
function blockPageZoom() {
  const stop = (e) => e.preventDefault();
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick']) document.addEventListener(ev, stop, { passive: false });
  document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  // If the page got zoomed anyway (iPhone double-tap), snap it back to normal size.
  const meta = document.querySelector('meta[name=viewport]');
  const base = meta && meta.content;
  const unzoom = () => {
    if (!meta || !window.visualViewport || visualViewport.scale <= 1.01) return;
    meta.content = base + ', minimum-scale=1';
    setTimeout(() => { meta.content = base; }, 300);
    window.scrollTo(0, 0);
  };
  if (window.visualViewport) { visualViewport.addEventListener('resize', unzoom); visualViewport.addEventListener('scroll', unzoom); }
  let lastTap = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now();
    if (now - lastTap < 350 && e.cancelable && !e.target.closest('.seg, #menu button, .screen button, .corner button')) e.preventDefault();
    lastTap = now;
  }, { passive: false });
}

function resize() {
  const dpr = pixelRatio();
  const c = R.canvas;
  c.width = Math.round(innerWidth * dpr);
  c.height = Math.round(innerHeight * dpr);
  const portrait = innerHeight > innerWidth && matchMedia('(pointer: coarse)').matches;
  $('#rotate').hidden = !(portrait && mode === 'play');
}

// ------------------------------------------------------------------ picking: team, then the players
// You play for a TEAM (הצרעות, a kids'-league club or a nation) against an opponent team.
// Then you pick which of the kids play; the rest of the line-up is the Hornets' cartoon heroes.
// At kick-off one of your kids is drawn to carry the special power, and the power is drawn too.
const pick = { step: 'team', teams: [], kids: [], dirty: true };
const POWER_KEYS = ['lightning', 'fire', 'muscle', 'ice', 'captain', 'wind', 'magnet'];
const POWER_ICON = { lightning: '⚡', fire: '🔥', muscle: '💪', ice: '❄', captain: '⭐', wind: '🌪', magnet: '🧲' };
const kidIds = () => PROFILES.map((p) => p.id);
const draw = (a) => a[(Math.random() * a.length) | 0];
const teamOfSettings = () => teamById(settings.team) || HORNETS;

function cleanSettings() {
  settings.players = [...new Set(settings.players || [])].filter((k) => kidIds().includes(k));
  if (!settings.players.length) settings.players = ['eitan'];
  if (!teamById(settings.team) || settings.team === 'vipers') settings.team = 'hornets';
  if (!VIEWS.includes(settings.view)) settings.view = settings.view === 'night' ? 'tv' : 'top';
  const pool = opponentsOf(settings.team);
  if (!pool.some((t) => t.id === settings.opponent)) rollOpponent(false);
  if (settings.oppKid && (settings.players.includes(settings.oppKid) || !kidIds().includes(settings.oppKid))) settings.oppKid = null;
  if (!settings.players.includes(settings.keeper)) settings.keeper = null; // the keeper is one of the kids who play
}
// A new opponent from your team's group; sometimes a kid who isn't playing for you leads it.
function rollOpponent(saveNow = true) {
  const pool = opponentsOf(settings.team), cur = settings.opponent;
  const choices = pool.length > 1 ? pool.filter((t) => t.id !== cur) : pool;
  settings.opponent = draw(choices).id;
  const free = kidIds().filter((k) => !(settings.players || []).includes(k));
  settings.oppKid = free.length && Math.random() < 0.4 ? draw(free) : null;
  if (saveNow) save();
}
// The power kid plays centre back; the other kids play left back, right back, line, left wing,
// right wing and, when all seven kids play, in goal; the Hornets fill the other places.
const FRIEND_SPOTS = ['LB', 'RB', 'PV', 'LW', 'RW', 'GK'];
// A kid picked as keeper (🧤) plays in goal.
function autoLineup(friends, keeper = null) {
  const out = {};
  if (keeper) out.GK = kidHero(profileById(keeper));
  const spots = FRIEND_SPOTS.filter((r) => !out[r]);
  friends.filter((k) => k !== keeper).slice(0, spots.length).forEach((k, i) => { out[spots[i]] = kidHero(profileById(k)); });
  for (const h of T.SQUADS[0].heroes) if (h.role !== 'CB' && !out[h.role]) out[h.role] = h;
  return out;
}
const CARD_HERO = { ...T.SQUADS[0].heroes[1], acc: [] }; // a plain player to show each team's shirt
const kitsFor = (teamId, oppId) => matchKits(KITS, teamById(teamId), teamById(oppId));

function miniCard(parent, onPick) {
  const b = document.createElement('button');
  b.className = 'lu-card';
  b.innerHTML = '<canvas aria-hidden="true"></canvas><b></b>';
  b.addEventListener('click', onPick);
  parent.appendChild(b);
  return { el: b, r: createRenderer(b.querySelector('canvas'), { preferGL: false }) };
}
function drawMini(r, hero, kit) {
  const cv = r.canvas;
  r.begin(0, -0.62, cv.height / 1.75, T.TP.clear);
  T.drawHero(r, hero, kit, { x: 0, y: 0.08, z: 0, face: Math.PI / 2, phase: 0, vx: 0, vy: 0 }, { t: 0 });
  if (kit.badge) T.drawFlag(r, kit.badge, 0.42, -1.12, 0.2); // national teams: their flag on the card
  else if (kit.crest) T.drawCrest(r, kit.crest, 0.4, -1.2, 0.27); // clubs: their emblem
  r.end();
}

function buildPick() {
  // screen 1: the team
  $('#teamTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) { pick.group = b.dataset.g; syncTeams(); }
  });
  pick.teams = ALL_TEAMS.map((t) => ({ t, ...miniCard($('#teamCards'), () => {
    settings.team = t.id;
    cleanSettings(); save();
    showPick('kids');
  }) }));
  pick.teams.forEach((c) => { c.el.querySelector('b').textContent = c.t.he; });
  // screen 2: which kids play (tap to add or take out; at least one kid plays)
  pick.kids = PROFILES.map((pr) => {
    const el = document.createElement('button');
    el.className = 'kid-card';
    el.innerHTML = '<span class="gk-toggle" role="button" aria-label="שוער">🧤</span><canvas aria-hidden="true"></canvas><b></b><small></small>';
    el.querySelector('b').textContent = pr.nameHe;
    el.addEventListener('click', (e) => {
      const on = settings.players.includes(pr.id);
      // the glove makes this kid the keeper (tap again: back on the court)
      if (e.target.closest('.gk-toggle')) {
        if (!on) settings.players = [...settings.players, pr.id];
        settings.keeper = settings.keeper === pr.id ? null : pr.id;
        cleanSettings(); save(); syncKids();
        return;
      }
      if (on && settings.players.length === 1) { $('#kidHint').textContent = 'צריך לפחות ילד אחד בקבוצה'; return; }
      settings.players = on ? settings.players.filter((k) => k !== pr.id) : [...settings.players, pr.id];
      cleanSettings(); save(); syncKids();
    });
    $('#kidCards').appendChild(el);
    return { pr, el, r: createRenderer(el.querySelector('canvas'), { preferGL: false }) };
  });
  $('#oppChip').addEventListener('click', () => { if (settings.team !== 'hornets') { rollOpponent(); syncKids(); } });
  $('#go').addEventListener('click', () => (pick.cup ? startCup() : newMatch()));
  $('#pickBack').addEventListener('click', goBack);
}
function syncTeams() {
  const g = pick.group || teamOfSettings().group;
  pick.group = g;
  $('#teamTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.g === g));
  for (const c of pick.teams) {
    c.el.hidden = c.t.group !== g;
    c.el.classList.toggle('sel', c.t.id === settings.team);
  }
  pick.dirty = true;
}
function syncKids() {
  const opp = teamById(settings.opponent);
  for (const k of pick.kids) {
    const on = settings.players.includes(k.pr.id);
    const gk = on && settings.keeper === k.pr.id;
    k.el.classList.toggle('in', on);
    k.el.classList.toggle('gk', gk);
    k.el.querySelector('small').textContent = gk ? '🧤 שוער' : on ? '✓ משחק' : '＋ להוסיף';
  }
  $('#kidHint').textContent = '🎲 בתחילת המשחק נגריל מי מקבל כוח מיוחד · 🧤 הופך ילד לשוער';
  // a tournament draws its own opponents
  $('#oppChip').hidden = !!pick.cup;
  $('#go').textContent = pick.cup ? '🏆 מתחילים טורניר' : 'יאללה, משחקים!';
  const withKid = settings.oppKid ? ` · עם ${profileById(settings.oppKid).nameHe}` : '';
  const oc = $('#oppChip');
  oc.textContent = `נגד ${opp.he}${withKid}` + (settings.team === 'hornets' ? '' : ' 🔀');
  oc.disabled = settings.team === 'hornets';
  oc.style.setProperty('--shirt', kitsFor(settings.team, settings.opponent)[1].shirt);
  $('#pickTitle').textContent = `מי משחק ב${teamOfSettings().he}?`;
}
function showPick(step) {
  pick.step = step;
  cleanSettings();
  $('#stepTeam').hidden = step !== 'team';
  $('#stepKids').hidden = step !== 'kids';
  if (step === 'team') { pick.group = teamOfSettings().group; syncTeams(); $('#pickTitle').textContent = 'באיזו קבוצה משחקים?'; }
  else syncKids();
  if (mode !== 'pick') setMode('pick');
  const dpr = pixelRatio();
  for (const c of step === 'team' ? pick.teams : pick.kids) {
    const cv = c.r.canvas;
    cv.width = Math.round(cv.clientWidth * dpr) || 120; cv.height = Math.round(cv.clientHeight * dpr) || 120;
  }
  pick.dirty = true;
}
function renderPick() {
  if (pick.step === 'kids') {
    for (const k of pick.kids) {
      const r = k.r, cv = r.canvas;
      r.begin(0, -1.0, cv.height / 4.6, T.TP.clear);
      drawPortrait(r, k.pr, TEMPLATES[k.pr.power] || TEMPLATES.lightning, now);
      r.end();
    }
    return;
  }
  if (!pick.dirty) return;
  pick.dirty = false;
  for (const c of pick.teams) if (!c.el.hidden) drawMini(c.r, CARD_HERO, kitsFor(c.t.id, opponentsOf(c.t.id)[0].id)[0]);
}
// Back: kids -> team -> menu; in a match it pauses.
function goBack() {
  if (mode === 'pick') { if (pick.step === 'kids') showPick('team'); else toMenu(); }
  else if (mode === 'cup') toMenu();
  else if (mode === 'play') setMode('paused');
  else if (mode === 'paused') setMode('play');
  else if (mode === 'break') toMenu();
  if ($('#rules') && !$('#rules').hidden) $('#rules').hidden = true;
  if (!$('#settings').hidden) $('#settings').hidden = true;
}

function startDemo() {
  game = new Game({ human: -1, halfLen: 600, difficulty: 'normal', rules: 'full' });
}

// The setup of the current match, kept for "מתחילים מחדש" and "עוד משחק!".
let setup = null;
function newMatch(cup = null) {
  cleanSettings();
  // the power kid plays centre back, so it is never the keeper (unless the keeper is the only kid)
  const field = settings.players.filter((k) => k !== settings.keeper);
  const keeper = field.length ? settings.keeper : null;
  const captain = draw(field.length ? field : settings.players), friends = settings.players.filter((k) => k !== captain);
  setup = {
    team: cup ? settings.cup.team : settings.team, opponent: cup ? cup.opponent : settings.opponent, oppKid: cup ? null : settings.oppKid, cup: !!cup,
    captain, friends, keeper, lineup: autoLineup(friends, keeper),
    power: draw(POWER_KEYS), oppPower: draw(POWER_KEYS),
  };
  if (!cup) settings.played = true;
  save();
  goFullscreen();
  startMatch();
}
function startMatch() {
  if (!setup) return newMatch();
  sound.unlock();
  game = new Game({
    human: 0,
    halfLen: +settings.half,
    difficulty: settings.difficulty,
    rules: settings.rules,
    hero: setup.captain,
    power: setup.power,
    rivalHero: setup.oppKid,
    rivalPower: setup.oppPower,
    lineup: setup.lineup,
    kits: kitsFor(setup.team, setup.opponent),
  });
  $('.board .home .abbr').textContent = game.teams[0].kit.abbr;
  $('.board .away .abbr').textContent = game.teams[1].kit.abbr;
  $('.board .home .kit').style.background = game.teams[0].kit.shirt;
  $('.board .away .kit').style.background = game.teams[1].kit.shirt;
  game.input = input.state;
  // tell everyone who got the power this time
  const cap = profileById(setup.captain);
  game.say(`הכוח של ${cap.nameHe}`, `${POWER_ICON[setup.power]} ${TEMPLATES[setup.power].label}`, 2.6, 'info');
  setMode('play');
  requestWakeLock();
  if (input.touchUsed || matchMedia('(pointer: coarse)').matches) document.body.classList.add('touch');
}
// Same teams, new opponent (end of the match).
function newOpponent() {
  settings.team = setup ? setup.team : settings.team;
  rollOpponent();
  setup.opponent = settings.opponent; setup.oppKid = settings.oppKid;
  setup.oppPower = draw(POWER_KEYS);
  startMatch();
}
function goFullscreen() {
  if (!matchMedia('(pointer: coarse)').matches || document.fullscreenElement || !document.fullscreenEnabled) return;
  try {
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {})).catch(() => {});
  } catch {}
}
// Home screen: "שחקו שוב" with last time's setup, or "יאללה, משחקים!" the first time.
function syncHome() {
  cleanSettings();
  const back = settings.played;
  $('#againBox').hidden = !back;
  $('#play').textContent = back ? 'משחק חדש' : 'יאללה, משחקים!';
  $('#play').className = back ? 'ghost' : 'cta';
  const c = settings.cup;
  $('#cupBtn').textContent = c && !cupDone(c) ? `🏆 ממשיכים בטורניר (משחק ${c.round + 1})` : '🏆 טורניר';
  if (back) {
    $('#againSub').textContent = `${teamOfSettings().short} נגד ${teamById(settings.opponent).short} · ${settings.players.map((k) => profileById(k).nameHe).join(', ')}`;
  }
}

function setMode(m) {
  mode = m;
  input.reset();
  $('#menu').hidden = m !== 'menu';
  $('#pick').hidden = m !== 'pick';
  $('#cup').hidden = m !== 'cup';
  $('#pause').hidden = m !== 'paused';
  $('#break').hidden = m !== 'break';
  $('#hud').hidden = m === 'menu' || m === 'pick' || m === 'cup';
  $('#touch').hidden = m !== 'play';
  if (m !== 'menu') { $('#rules').hidden = true; $('#settings').hidden = true; }
  resize();
}

let wakeLock = null;
async function requestWakeLock() {
  try { if (navigator.wakeLock && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) checkVersion();
  if (document.hidden && mode === 'play') setMode('paused');
  if (sound.ctx) { if (document.hidden) sound.ctx.suspend(); else sound.ctx.resume(); }
  if (!document.hidden && mode === 'play') requestWakeLock();
});

// ------------------------------------------------------------------ UI
function bindUI() {
  cleanSettings(); // old or broken saved choices are fixed before anything shows them
  document.querySelectorAll('.seg').forEach((seg) => {
    const key = seg.dataset.key;
    const sync = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(settings[key])));
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      settings[key] = b.dataset.v;
      save(); sync();
    });
    sync();
  });
  $('#play').addEventListener('click', () => { sound.unlock(); pick.cup = false; showPick('team'); });
  $('#cupBtn').addEventListener('click', () => {
    sound.unlock();
    if (settings.cup && !cupDone(settings.cup)) showCup();
    else { pick.cup = true; showPick('team'); }
  });
  $('#cupBack').addEventListener('click', toMenu);
  $('#cupPlay').addEventListener('click', () => {
    const c = settings.cup;
    if (!c || cupDone(c)) { pick.cup = true; showPick('team'); }
    else newMatch({ opponent: opponentNow(c) });
  });
  // a new tournament throws away the one in progress: the button asks for a second tap first
  let sure = 0;
  $('#cupNew').addEventListener('click', () => {
    const c = settings.cup;
    if (c && !cupDone(c) && Date.now() - sure > 3000) { sure = Date.now(); $('#cupNew').textContent = 'בטוח? עוד לחיצה'; return; }
    sure = 0; pick.cup = true; showPick('team');
  });
  $('#again').addEventListener('click', () => { sound.unlock(); newMatch(); });
  $('#openSettings').addEventListener('click', () => { $('#settings').hidden = false; });
  $('#openRules').addEventListener('click', () => { $('#rules').hidden = false; });
  $('#toRules').addEventListener('click', () => { $('#rules').hidden = false; });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { $('#' + b.dataset.close).hidden = true; }));
  $('#btnPause').addEventListener('click', togglePause);
  input.onPause = togglePause;
  $('#resume').addEventListener('click', () => setMode('play'));
  $('#restart').addEventListener('click', () => startMatch());
  $('#toMenu').addEventListener('click', toMenu);
  $('#brMenu').addEventListener('click', toMenu);
  $('#brNext').addEventListener('click', () => {
    if (game.state === 'halftime') { game.startSecondHalf(); setMode('play'); }
    else if (setup && setup.cup) showCup();
    else startMatch();
  });
  $('#brNewOpp').addEventListener('click', newOpponent);
  const vb = $('#btnView');
  const syncView = () => {
    vb.setAttribute('aria-label', 'תצוגה: ' + VIEW_NAMES[settings.view]);
    vb.dataset.view = settings.view;
  };
  syncView();
  vb.addEventListener('click', () => {
    settings.view = VIEWS[(VIEWS.indexOf(settings.view) + 1) % VIEWS.length]; save(); syncView();
    if (game) game.say('תצוגה: ' + VIEW_NAMES[settings.view], '', 1.2, 'soft');
  });
  const mb = $('#btnMusic'), sb = $('#btnSound');
  const syncSound = () => {
    mb.textContent = sound.musicOn ? 'מוזיקה: פועלת' : 'מוזיקה: כבויה';
    sb.textContent = sound.muted ? 'צלילים: כבויים' : 'צלילים: פועלים';
  };
  syncSound();
  mb.addEventListener('click', () => {
    sound.unlock();
    sound.setMusic(!sound.musicOn); settings.music = sound.musicOn; save(); syncSound();
  });
  sb.addEventListener('click', () => {
    sound.unlock();
    sound.muted = !sound.muted; settings.sound = !sound.muted; save(); syncSound();
  });
  $('#btnFull').hidden = !document.fullscreenEnabled;
  $('#btnFull').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        try { await screen.orientation.lock('landscape'); } catch {}
      }
    } catch {}
  });
  // the phone's back button (and Esc on the picking screens) goes back a step; in a match it pauses
  history.replaceState({ hb: 'base' }, '');
  history.pushState({ hb: 'game' }, '');
  addEventListener('popstate', () => {
    if (mode === 'menu' && $('#rules').hidden && $('#settings').hidden) { history.back(); return; }
    goBack();
    history.pushState({ hb: 'game' }, '');
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && mode !== 'play' && mode !== 'paused') goBack(); });
  if (matchMedia('(pointer: coarse)').matches) document.body.classList.add('touch');
  syncHome();
  for (const ev of ['pointerdown', 'touchend', 'click', 'keydown']) {
    addEventListener(ev, () => sound.unlock(), { passive: true, capture: true });
  }
}

function togglePause() {
  if (mode === 'play') setMode('paused');
  else if (mode === 'paused') setMode('play');
}

function toMenu() {
  startDemo();
  setMode('menu');
  syncHome();
  reloadIfNew();
}

// A new version reaches the phone by itself, with no need to close the site: the deploy writes the
// version into VERSION and into version.txt. Every minute (and when the game comes back to the
// screen) we look at version.txt; when it changed, the game reloads on the home screen, never in a match.
const VERSION = 'dev';
let newVersion = false;
async function checkVersion() {
  if (VERSION === 'dev' || newVersion) return reloadIfNew();
  try {
    const r = await fetch('version.txt', { cache: 'no-store' });
    const v = r.ok ? (await r.text()).trim() : '';
    if (v && v !== VERSION) newVersion = true;
  } catch {} // offline: keep playing this version
  reloadIfNew();
}
function reloadIfNew() {
  const quiet = mode === 'menu' && $('#settings').hidden && $('#rules').hidden;
  if (newVersion && quiet) location.reload();
}

// ------------------------------------------------------------------ loop
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (t - last) / 1000 || 0);
  last = t;
  now += dt;
  const demo = inMenus();
  if (mode === 'play' || demo) {
    if (mode === 'play') input.read();
    acc += dt;
    let n = 0;
    while (acc >= STEP && n < 8) { game.step(STEP); acc -= STEP; n++; }
    if (n === 8) acc = 0;
    handleEvents();
    if (demo) {
      if (game.state === 'halftime') game.startSecondHalf();
      else if (game.state === 'fulltime') startDemo();
    } else if (game.state === 'halftime' || game.state === 'fulltime') showBreak();
  }
  if (mode === 'pick') renderPick();
  excite = Math.max(0, excite - dt * 0.35);
  if (party && (party.t += dt) > PARTY_LEN) party = null;
  if (party && mode !== 'play' && mode !== 'paused') party = null;
  document.body.classList.toggle('party', !!party);
  updateCamera(dt);
  render();
  if (!inMenus()) updateHUD();
}

function handleEvents() {
  const live = mode === 'play';
  for (const e of game.events) {
    if (!live) continue;
    switch (e.type) {
      case 'whistle': sound.whistle(e.n, e.short); break;
      case 'goal': {
        excite = 1;
        sound.crowd(e.team === 0 ? 0.55 : 0.3, 3);
        if (e.team === 0 && navigator.vibrate) try { navigator.vibrate([30, 40, 60]); } catch {}
        // a kid scored: their own celebration fills the screen for a moment
        const s = game.all.find((p) => p.id === e.scorer), kid = s && s.hero.kid;
        if (kid) {
          const pr = profileById(kid), pt = partyOf(kid);
          party = { pr, tp: TEMPLATES[pr.power] || TEMPLATES.lightning, fx: pt.fx, t: 0 };
          game.say('גול!', pt.text, 2.2, 'goal');
          if (e.team === 0) sound.fanfare();
        }
        break;
      }
      case 'shot': sound.thud(0.5, 190); break;
      case 'pass': sound.thud(0.18, 240); break;
      case 'catch': sound.thud(0.12, 320); break;
      case 'save': sound.thud(0.5, 95); sound.crowd(0.15, 1.2); excite = Math.max(excite, 0.4); break;
      case 'post': sound.thud(0.5, 900); break;
      case 'block': sound.thud(0.4, 120); break;
      case 'card': sound.crowd(0.12, 1); break;
      case 'power': {
        const tp = TEMPLATES[e.kind];
        if (tp && sound[tp.sound]) sound[tp.sound]();
        sound.crowd(0.4, 2.5); excite = 1;
        if (navigator.vibrate) try { navigator.vibrate([40, 30, 80]); } catch {}
        break;
      }
      case 'powershot': sound.whoosh(); if (e.kind === 'lightning') sound.zap(); break;
    }
  }
  game.events.length = 0;
}

function updateCamera(dt) {
  const c = R.canvas;
  if (isTV()) {
    let tx = W / 2, ty = CY;
    if (!inMenus()) {
      const b = game.ball, r = b.owner || b;
      tx = r.x + (game.teams[game.poss].defX === 0 ? 1 : -1) * 2.5; ty = r.y;
    }
    tvCam.update(c.width, c.height, tx, ty, dt, false);
    return;
  }
  let ppm, tx, ty;
  if (inMenus()) {
    ppm = Math.min(c.width / 50, c.height / 27);
    tx = W / 2 - (c.width / ppm) * 0.12; ty = H / 2;
  } else {
    // Fixed, readable zoom on every screen: at least 24 m of court across and 13 m top to bottom
    // (on a phone held sideways that is about 28 × 13 m, so you always see where you are).
    ppm = Math.min(c.width / 24, c.height / 13);
    const b = game.ball, r = b.owner || b;
    const s = game.teams[game.poss].defX === 0 ? 1 : -1;
    tx = r.x + s * 2.5; ty = r.y - (b.z || 0) * Z2Y * 0.5;
  }
  const hw = c.width / 2 / ppm, hh = c.height / 2 / ppm;
  const minX = -4.5, maxX = W + 4.5, minY = -4, maxY = H + 3.5;
  tx = hw * 2 >= maxX - minX ? W / 2 : Math.min(Math.max(tx, minX + hw), maxX - hw);
  ty = hh * 2 >= maxY - minY ? H / 2 : Math.min(Math.max(ty, minY + hh), maxY - hh);
  const k = inMenus() ? 1 : 1 - Math.exp(-dt * 4.5);
  cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k; cam.ppm = ppm;
}

// ------------------------------------------------------------------ render
const ents = [];
const HINT = T.col('#ffd23f'), SOFT = T.col('#ffffff', 0.45);
const trail = [];
function render() {
  const g = game, b = g.ball;
  if (party && !inMenusOrBreak()) { renderParty(); return; }
  if (g.splash > 0 && !inMenus()) { renderSplash(g.splash); return; }
  if (b.power && !b.owner && b.state !== 'dead') {
    trail.push({ x: b.x, y: b.y, z: b.z });
    if (trail.length > 26) trail.shift();
  } else trail.length = 0;
  if (isTV()) {
    if (!floorReady) { R.setFloor(makeFloor(createRenderer).canvas, [-14, -12, W + 14, H + 12]); floorReady = true; }
    if (!tvCam.ready || tvCam.w !== R.canvas.width || tvCam.h !== R.canvas.height) tvCam.update(R.canvas.width, R.canvas.height, tvCam.x, tvCam.y, 0, true);
    const my = input.state.my;
    renderTV(R, tvCam, {
      game: g, now, excite, trail, mode, hint: HINT, soft: SOFT,
      aimY: Math.abs(my) > 0.25 ? my * 1.3 : 0, ruleDots: drawRuleDots,
    });
    return;
  }
  R.begin(cam.x, cam.y, cam.ppm, T.TP.clear);
  T.drawToonArena(R, now, excite);
  T.drawToonGoalBack(R, 0);
  T.drawToonGoalBack(R, W);

  const c = g.controlled;
  if (c && c.active && mode !== 'menu') T.drawMarker(R, c, now, HINT);
  if (g.passHint) T.drawMarker(R, g.passHint, now, SOFT);

  ents.length = 0;
  for (const p of g.all) ents.push({ y: p.y, p });
  g.refs.forEach((f, i) => ents.push({ y: f.y, ref: f, i }));
  ents.push({ y: (b.owner ? b.owner.y : b.y) + 0.01, ball: true });
  ents.push({ y: POST_HI, post: 0 });
  ents.push({ y: POST_HI, post: W });
  ents.sort((a, z) => a.y - z.y);
  const alert = b.state === 'shot';
  for (const e of ents) {
    if (e.p) {
      const p = e.p;
      if (p.frozen > 0 && !p.iced) T.drawPowerAura(R, p, now, '#7fe7ff');
      else if (p.effects.length && g.powers.teams[p.team]) T.drawPowerAura(R, p, now, g.powers.teams[p.team].template.aura);
      T.drawHero(R, p.hero, g.teams[p.team].kit, p, {
        t: now,
        hasBall: b.owner === p,
        dribbling: b.owner === p && p.carry === 'drib',
        alert: alert && p.gk && g.teams[p.team].defX === b.goalX,
      });
      if (p.frozen > 0 && p.iced) T.drawIceBlock(R, p, now);
    } else if (e.ref) {
      T.drawToonRef(R, e.ref, g.signal && e.i === 0 ? g.signal.type : null, now);
    } else if (e.ball) {
      if (b.power) { T.drawPowerTrail(R, b.power, trail, now); T.drawPowerBall(R, b.power, b.x, b.y, b.z, now); }
      else if (b.state !== 'dead' || g.state === 'goal') T.drawToonBall(R, b.x, b.y, b.z, b.owner ? 0 : now);
    } else T.toonPost(R, e.post, POST_HI);
  }

  if (c && c.active && mode !== 'menu') {
    T.drawHeadTag(R, c, now, HINT);
    drawRuleDots(R, c);
    if (c.charging) drawAim(c);
  }
  R.end();
}

// A kid's goal celebration: the kid in close-up (in their own power's costume), with their confetti.
let party = null;
const PARTY_LEN = 1.9;
const inMenusOrBreak = () => inMenus() || mode === 'break';
function renderParty() {
  const c = R.canvas, k = party.t / PARTY_LEN;
  R.begin(0, -0.75, (c.height / 5.4) * Math.min(1, 0.6 + party.t * 2.5), T.TP.clear);
  drawPortrait(R, party.pr, party.tp, now, Math.min(1, party.t / 0.2));
  drawParty(R, party.fx, now, k);
  R.end();
}

// Full-screen POWER close-up: Eitan with a big head, flexing, looking at you.
function renderSplash(left) {
  const c = R.canvas, total = 1.8, k = total - left;
  const zoom = Math.min(1, 0.55 + k * 2.2);           // quick zoom-in
  R.begin(0, -0.75, (c.height / 5.4) * zoom, T.TP.clear);
  const info = game.splashInfo;
  drawPortrait(R, info.profile, info.template, now, Math.min(1, k / 0.25));
  R.end();
}

function drawRuleDots(R, p) {
  if (!game.full || game.ball.owner !== p || p.gk) return;
  const y = p.y - p.z * Z2Y - 1.5;
  if (p.carry === 'fresh' || p.carry === 'held' || (game.lock && game.lock.p === p && game.state === 'play')) {
    const left = 3 - p.holdT;
    for (let i = 0; i < 3; i++) {
      R.ellipse(p.x - 0.2 + i * 0.2, y, 0.075, 0.075, T.TP.ink);
      R.ellipse(p.x - 0.2 + i * 0.2, y, 0.055, 0.055, i < left ? T.TP.white : SOFT);
    }
  }
  if (p.carry === 'held') {
    const steps = 3 - Math.floor(p.stepDist / 0.87);
    for (let i = 0; i < 3; i++) {
      R.rect(p.x - 0.2 + i * 0.2, y - 0.19, 0.065, 0.065, T.TP.ink, 0, 0.02);
      R.rect(p.x - 0.2 + i * 0.2, y - 0.19, 0.045, 0.045, i < steps ? HINT : SOFT, 0, 0.01);
    }
  }
}

function drawAim(p) {
  const t = game.teams[p.team], ax = t.defX === 0 ? W : 0;
  const my = input.state.my;
  const ty = CY + (Math.abs(my) > 0.25 ? my * 1.3 : 0);
  const x0 = p.x, y0 = p.y, dx = ax - x0, dy = ty - y0, d = Math.hypot(dx, dy);
  const n = Math.floor(d / 0.6);
  const col = T.col('#ffd23f', Math.round((0.35 + p.charge * 0.6) * 20) / 20);
  for (let i = 1; i < n; i += 2) {
    const a = i / n, b2 = Math.min(1, (i + 1) / n);
    R.line(x0 + dx * a, y0 + dy * a, x0 + dx * b2, y0 + dy * b2, 0.035 + p.charge * 0.03, col);
  }
}

// ------------------------------------------------------------------ HUD
let lastMsg = null, hudKey = '';
function updateHUD() {
  const g = game;
  $('#s0').textContent = g.teams[0].score;
  $('#s1').textContent = g.teams[1].score;
  $('#clock').textContent = g.clockText();
  $('#half').textContent = g.half === 1 ? 'מחצית 1' : 'מחצית 2';

  if (g.msg !== lastMsg) {
    lastMsg = g.msg;
    const bn = $('#banner');
    if (g.msg) {
      $('#bTitle').textContent = g.msg.title;
      $('#bSub').textContent = g.msg.sub || '';
      $('#bSub').hidden = !g.msg.sub;
      bn.className = `banner show ${g.msg.kind}`;
    } else bn.className = 'banner';
  }

  $('#passive').hidden = !g.passive;
  if (g.passive) $('#passLeft').textContent = Math.max(0, 4 - g.passivePasses);

  const susp = g.all.filter((p) => !p.active);
  const key = susp.map((p) => p.id + ':' + Math.ceil(p.susp)).join(',');
  if (key !== hudKey) {
    hudKey = key;
    $('#susp').innerHTML = susp.map((p) => {
      const s = Math.ceil(p.susp);
      return `<span class="chip"><i style="background:${g.teams[p.team].kit.shirt}"></i>#${p.num} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}</span>`;
    }).join('');
  }

  const b = g.ball, h = 0;
  const attacking = b.owner && b.owner.team === h;
  const gkBall = attacking && b.owner.gk;
  const la = attacking ? 'מסירה' : 'החלף', lb = gkBall ? 'הוצאה' : attacking ? 'זריקה' : 'חטיפה';
  if ($('#lA').textContent !== la) { $('#lA').textContent = la; $('#kA').textContent = la; }
  if ($('#lB').textContent !== lb) { $('#lB').textContent = lb; $('#kB').textContent = lb; }
  const e = Math.round((g.teams[h].energy / ENERGY_MAX) * 100);
  $('#btnP').style.setProperty('--e', e);
  const ready = POWERS_ENABLED && e >= 100;
  const armed = !!(g.powers.teams[h] && g.powers.teams[h].armed);
  $('#btnP').classList.toggle('ready', ready && !armed);
  $('#btnP').classList.toggle('armed', armed);
  $('#btnP').querySelector('small').textContent = !POWERS_ENABLED ? 'בקרוב' : armed ? 'דרוך!' : ready ? 'מוכן!' : `${e}%`;
}

function showBreak() {
  if (mode === 'break') return;
  const g = game;
  const [a, z] = g.teams;
  const half = g.state === 'halftime';
  $('#brEyebrow').textContent = half ? 'מחצית' : a.score > z.score ? 'סיום · ניצחתם!' : a.score < z.score ? `סיום · ${z.kit.he} ניצחו` : 'סיום · תיקו';
  $('#brScore').textContent = `${a.score} : ${z.score}`;
  const rows = [['שערים', 'goals'], ['זריקות', 'shots'], ['הצלות', 'saves'], ['חטיפות', 'steals'], ['עבירות', 'fouls'], ['2 דקות', 'suspensions']];
  $('#brStats').innerHTML = rows.map(([l, k]) => `<tr><td>${a.stats[k]}</td><td>${l}</td><td>${z.stats[k]}</td></tr>`).join('');
  $('#brNext').textContent = half ? 'למחצית השנייה' : setup && setup.cup ? '🏆 לטבלה' : 'עוד משחק!';
  // a new opponent only after the match, and not for הצרעות (they always meet הצפעונים)
  $('#brNewOpp').hidden = half || !setup || setup.team === 'hornets' || setup.cup;
  // a tournament match counts once, when it ends
  if (!half && setup && setup.cup && !setup.counted && settings.cup && !cupDone(settings.cup)) {
    setup.counted = true;
    recordRound(settings.cup, a.score, z.score);
    save();
  }
  setMode('break');
}

// ------------------------------------------------------------------ the tournament (js/cup.js)
function startCup() {
  cleanSettings();
  const pool = settings.team === 'hornets'
    ? ['vipers', ...CLUBS.map((c) => c.id).sort(() => Math.random() - 0.5).slice(0, 2)] // הצרעות, הצפעונים and two clubs
    : opponentsOf(settings.team).map((t) => t.id);
  settings.cup = newCup(settings.team, pool);
  save();
  showCup();
}
function showCup() {
  const c = settings.cup;
  if (!c) { toMenu(); return; }
  const done = cupDone(c), rows = cupTable(c), kits = c.teams.map((id) => kitsFor(id, c.teams.find((x) => x !== id))[0]);
  $('#cupTitle').textContent = `טורניר ${teamById(c.team).he}`;
  const champ = teamById(rows[0].id);
  $('#cupSay').textContent = done
    ? (rows[0].i === 0 ? '🏆 אתם האלופים!' : `🏆 ${champ.he} אלופי הטורניר`)
    : c.round === 0 ? 'כל קבוצה משחקת נגד כל קבוצה. ניצחון = 2 נקודות, תיקו = נקודה' : `אחרי ${c.round} משחקים מתוך 3`;
  $('#cupTable').innerHTML = '<tr><th>#</th><th>קבוצה</th><th>מש׳</th><th>נ׳</th><th>ת׳</th><th>ה׳</th><th>שערים</th><th>נק׳</th></tr>' + rows.map((r, n) =>
    `<tr class="${r.i === 0 ? 'me' : ''}"><td>${done && n === 0 ? '🏆' : n + 1}</td><td class="team"><i style="background:${kits[r.i].shirt}"></i>${teamById(r.id).he}</td>` +
    `<td>${r.played}</td><td>${r.won}</td><td>${r.drawn}</td><td>${r.lost}</td><td dir="ltr">${r.gf}:${r.ga}</td><td class="pts">${r.pts}</td></tr>`).join('');
  const opp = opponentNow(c);
  $('#cupPlay').textContent = done ? '🏆 טורניר חדש' : `למשחק ${c.round + 1}: נגד ${teamById(opp).he}`;
  $('#cupNew').hidden = done;
  $('#cupNew').textContent = 'טורניר חדש';
  if (mode === 'play' || mode === 'break') startDemo();
  setMode('cup');
}

// Read-only handle for automated tests (tests/e2e.mjs).
// for tests: look at the game, and replay the current match with some choices fixed (e.g. the power)
window.handball = { get game() { return game; }, get mode() { return mode; }, get setup() { return setup; }, input,
  get party() { return party && { kid: party.pr.id, fx: party.fx }; },
  get cup() { return settings.cup; },
  replayWith(o) { Object.assign(setup, o); if (o.friends) setup.lineup = autoLineup(setup.friends, setup.keeper); startMatch(); } };

boot();
