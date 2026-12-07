/* Meditation Timer
 *
 * How the end tone survives a locked screen on iOS:
 * a web page's timers are suspended when the phone locks, but media playback
 * is not. So Start builds one audio file — silence for the whole session,
 * followed by the tone — and plays it. The tone is part of the recording, so
 * it sounds on time with the screen off, with no JavaScript running.
 *
 * The UI clock always reads wall-clock time (endAt), so it is correct again
 * the moment the screen wakes. If playback was interrupted (a call, another
 * app taking audio), the page plays the tone itself through Web Audio when it
 * sees the session end.
 */
(() => {
  'use strict';

  // Add #test to the URL to get a 1-minute option in the empty grid cell.
  const TEST = location.hash === '#test';
  const OPTIONS = TEST ? [10, 15, 20, 30, 40, 50, 60, 1] : [10, 15, 20, 30, 40, 50, 60];
  const TONES = ['bell', 'bowl', 'chime'];
  const THEMES = [
    { id: 'quiet', name: 'Quiet', desc: 'No lines, a big number, one red bar',  ground: '#f3f2f2' },
    { id: 'ring',  name: 'Ring',  desc: 'Centred on a circle that fills in',    ground: '#ffffff' },
    { id: 'list',  name: 'List',  desc: 'Just numbers in a column',             ground: '#f3f2f2' },
    { id: 'night', name: 'Night', desc: 'Dark and dim for a quiet room',        ground: '#0d0c0c' },
  ];
  const WAV_RATE = 8000;        // 8 kHz, 8-bit mono: 8 KB per second (60 min ≈ 29 MB)
  const STORE_KEY = 'meditation-timer:v1';

  const $ = (id) => document.getElementById(id);
  const app = $('app');
  const audio = $('session-audio');
  const themeMeta = document.querySelector('meta[name="theme-color"]');

  // ── state ───────────────────────────────────────────────────────────────
  const state = { screen: 'set', mins: 20, tone: 'bell', theme: 'quiet', startAt: 0, endAt: 0 };
  let tickTimer = 0;
  let audioUrl = null;
  let ac = null;
  let previewSrc = null;

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      if (OPTIONS.includes(s.mins)) state.mins = s.mins;
      if (TONES.includes(s.tone)) state.tone = s.tone;
      if (THEMES.some((t) => t.id === s.theme)) state.theme = s.theme;
      if (s.screen === 'run' && s.endAt > Date.now()) {
        Object.assign(state, { screen: 'run', startAt: s.startAt, endAt: s.endAt, mins: s.mins });
      }
    } catch (e) { /* storage unavailable — defaults are fine */ }
  }
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (e) { /* ignore */ }
  }

  // ── tone synthesis (same recipe as the design prototype) ────────────────
  // Each tone rings RINGS times (until Stop is pressed); gap = seconds between rings.
  const RINGS = 10;
  const TONE_SPEC = {
    bell:  { base: 528, partials: [1, 2.4, 3.9],  gap: 3,   decay: 3.5 },
    bowl:  { base: 220, partials: [1, 2.71, 5.1], gap: 4.5, decay: 6 },
    chime: { base: 880, partials: [1, 2, 3],      gap: 2,   decay: 3.5 },
  };
  const RING = 6; // each partial rings for 6 s after its strike

  function toneLength(kind, strikes = RINGS) {
    return (strikes - 1) * TONE_SPEC[kind].gap + RING;
  }

  /** Render the tone to Float32 samples in [-1, 1]. */
  function renderTone(kind, rate, strikes = RINGS) {
    const s = TONE_SPEC[kind];
    const n = Math.ceil(toneLength(kind, strikes) * rate);
    const out = new Float32Array(n);
    const floor = 0.0001, attack = 0.01;
    for (let k = 0; k < strikes; k++) {
      const t0 = k * s.gap;
      s.partials.forEach((p, i) => {
        const peak = 0.25 / (i + 1);
        const decayEnd = s.decay / (i + 1);
        const w = 2 * Math.PI * s.base * p;
        const i0 = Math.floor(t0 * rate), i1 = Math.min(n, Math.ceil((t0 + RING) * rate));
        for (let j = i0; j < i1; j++) {
          const t = j / rate - t0;
          let g;
          if (t < attack) g = floor * Math.pow(peak / floor, t / attack);
          else if (t < decayEnd) g = peak * Math.pow(floor / peak, (t - attack) / (decayEnd - attack));
          else g = floor;
          out[j] += g * Math.sin(w * t);
        }
      });
    }
    return out;
  }

  /** WAV blob: `silenceSec` of silence, then the tone. 8-bit unsigned PCM. */
  function buildSessionWav(silenceSec, kind) {
    const tone = renderTone(kind, WAV_RATE);
    const silent = Math.round(silenceSec * WAV_RATE);
    const dataLen = silent + tone.length;
    const buf = new Uint8Array(44 + dataLen);
    const dv = new DataView(buf.buffer);
    const str = (off, s) => { for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); str(8, 'WAVE');
    str(12, 'fmt '); dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);          // PCM
    dv.setUint16(22, 1, true);          // mono
    dv.setUint32(24, WAV_RATE, true);
    dv.setUint32(28, WAV_RATE, true);   // byte rate
    dv.setUint16(32, 1, true);          // block align
    dv.setUint16(34, 8, true);          // bits per sample
    str(36, 'data'); dv.setUint32(40, dataLen, true);
    buf.fill(128, 44, 44 + silent);
    for (let i = 0; i < tone.length; i++) {
      const v = Math.round(128 + tone[i] * 127);
      buf[44 + silent + i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  // ── Web Audio (preview, replay, fallback) ───────────────────────────────
  /** Must first run inside a tap so iOS lets the context make sound later. */
  function ensureAudioContext() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      ac = ac || new AC();
      if (ac.state === 'suspended') ac.resume();
    } catch (e) { ac = null; }
    return ac;
  }

  function stopWebTone() {
    if (previewSrc) { const s = previewSrc; previewSrc = null; try { s.stop(); } catch (e) {} }
  }

  function playToneNow(kind, { preview = false } = {}) {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    stopWebTone();
    const data = renderTone(kind, ctx.sampleRate, preview ? 1 : RINGS);
    const len = preview ? Math.min(data.length, Math.ceil(ctx.sampleRate * 3)) : data.length;
    const b = ctx.createBuffer(1, len, ctx.sampleRate);
    b.copyToChannel(data.subarray(0, len), 0);
    const src = ctx.createBufferSource();
    src.buffer = b;
    if (preview) {
      // short fade so a cut-off preview doesn't click
      const g = ctx.createGain();
      g.gain.setValueAtTime(1, ctx.currentTime + len / ctx.sampleRate - 0.4);
      g.gain.linearRampToValueAtTime(0, ctx.currentTime + len / ctx.sampleRate);
      src.connect(g).connect(ctx.destination);
    } else {
      src.connect(ctx.destination);
    }
    src.start();
    previewSrc = src;
    if (!preview) {
      src.onended = () => { if (previewSrc === src) previewSrc = null; renderRinging(); };
      renderRinging();
    }
  }

  // ── ringing (Complete screen) ───────────────────────────────────────────
  function isRinging() {
    return state.screen === 'done' && (sessionAudioAlive() || !!previewSrc);
  }
  function stopRinging() {
    stopSessionAudio();
    stopWebTone();
    renderRinging();
  }
  function renderRinging() {
    const b = $('replay-btn');
    if (b) b.textContent = isRinging() ? 'Stop' : 'Play tone';
  }
  audio.addEventListener('ended', renderRinging);
  audio.addEventListener('pause', renderRinging);
  audio.addEventListener('playing', renderRinging);

  // ── session audio ───────────────────────────────────────────────────────
  function startSessionAudio(seconds) {
    stopSessionAudio();
    try {
      audioUrl = URL.createObjectURL(buildSessionWav(seconds, state.tone));
      audio.src = audioUrl;
      audio.currentTime = 0;
      const p = audio.play();
      if (p && p.catch) p.catch(() => { /* blocked — the page fallback will play the tone */ });
      setMediaSession();
    } catch (e) { /* fall back to Web Audio at the end */ }
  }

  function stopSessionAudio() {
    try { audio.pause(); } catch (e) {}
    audio.removeAttribute('src');
    try { audio.load(); } catch (e) {}
    if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = null;
      try { navigator.mediaSession.playbackState = 'none'; } catch (e) {}
    }
  }

  /** True while the recording is still heading for (or playing) its tone. */
  function sessionAudioAlive() {
    return !!audioUrl && !audio.paused && !audio.ended && audio.readyState > 0;
  }

  function setMediaSession() {
    if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
    const ms = navigator.mediaSession;
    ms.metadata = new MediaMetadata({
      title: `Meditation · ${state.mins} min`,
      artist: `Ends ${clockStr(new Date(state.endAt))}`,
      artwork: [
        { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    });
    // It's a timer, not a track: no seeking or skipping from the lock screen.
    for (const a of ['seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack']) {
      try { ms.setActionHandler(a, null); } catch (e) {}
    }
    try { ms.setActionHandler('play', () => audio.play()); } catch (e) {}
    // Stop/pause from the lock screen: ends the session, or silences the rings.
    const stopFromLockScreen = () => (state.screen === 'done' ? stopRinging() : endSession());
    try { ms.setActionHandler('stop', stopFromLockScreen); } catch (e) {}
    try { ms.setActionHandler('pause', stopFromLockScreen); } catch (e) {}
  }

  // ── actions ─────────────────────────────────────────────────────────────
  function pickMins(m) { state.mins = m; save(); render(); }

  function pickTone(t) {
    state.tone = t; save(); render();
    playToneNow(t, { preview: true });
  }

  function start() {
    ensureAudioContext();
    const now = Date.now();
    const total = state.mins * 60;
    Object.assign(state, { screen: 'run', startAt: now, endAt: now + total * 1000 });
    startSessionAudio(total);   // must be called inside the tap
    save(); render(); startTicking();
  }

  function endSession() {
    stopSessionAudio();
    state.screen = 'set'; save(); render(); stopTicking();
  }

  function finish() {
    // If the recording is playing, its tone is sounding (or about to) — leave it.
    // Otherwise playback was interrupted, so sound the tone here.
    const recordingWillRing = sessionAudioAlive();
    state.screen = 'done'; save(); render(); stopTicking();
    if (!recordingWillRing) playToneNow(state.tone);
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  }

  function done() {
    stopSessionAudio();
    stopWebTone();
    state.screen = 'set'; save(); render();
  }

  // ── clock ───────────────────────────────────────────────────────────────
  function tick() {
    if (state.screen !== 'run') return;
    if (Date.now() >= state.endAt) finish();
    else renderRun();
  }
  function startTicking() { stopTicking(); tickTimer = setInterval(tick, 250); tick(); }
  function stopTicking() { clearInterval(tickTimer); tickTimer = 0; }

  // Timers are frozen while the screen is off; catch up as soon as it wakes.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  window.addEventListener('pageshow', tick);
  window.addEventListener('focus', tick);

  // ── formatting ──────────────────────────────────────────────────────────
  function fmt(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function clockStr(d) {
    const h = d.getHours() % 12 || 12;
    return h + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  // ── rendering ───────────────────────────────────────────────────────────
  const grid = $('mins-grid');
  const toneRow = $('tone-row');

  function buildControls() {
    for (const m of (TEST ? OPTIONS : [...OPTIONS, null])) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cell';
      if (m == null) {
        b.classList.add('cell-empty');
        b.disabled = true;
        b.setAttribute('aria-hidden', 'true');
        b.tabIndex = -1;
      } else {
        b.setAttribute('role', 'radio');
        b.dataset.mins = m;
        b.setAttribute('aria-label', `${m} minutes`);
        b.innerHTML = `<span class="cell-num">${m}</span><span class="cell-unit">min</span>`;
        b.addEventListener('click', () => pickMins(m));
      }
      grid.appendChild(b);
    }

    const lbl = document.createElement('div');
    lbl.className = 'tones-label label label-sm';
    lbl.textContent = 'Tone';
    lbl.setAttribute('aria-hidden', 'true');
    toneRow.appendChild(lbl);
    for (const t of TONES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tone';
      b.setAttribute('role', 'radio');
      b.dataset.tone = t;
      b.textContent = t[0].toUpperCase() + t.slice(1);
      b.addEventListener('click', () => pickTone(t));
      toneRow.appendChild(b);
    }

    // Arrow keys move within each radio group.
    for (const group of [grid, toneRow]) {
      group.addEventListener('keydown', (e) => {
        const items = [...group.querySelectorAll('[role="radio"]')];
        const i = items.indexOf(document.activeElement);
        if (i < 0) return;
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        const next = items[(i + d + items.length) % items.length];
        next.focus(); next.click();
      });
    }
  }

  function renderRun() {
    const total = state.mins * 60000;
    const rem = Math.max(0, state.endAt - Date.now());
    $('remaining').textContent = fmt(rem);
    app.style.setProperty('--p', Math.min(1, Math.max(0, 1 - rem / total)).toFixed(4));
    document.title = `${fmt(rem)} · Meditation`;
  }

  function render() {
    app.dataset.screen = state.screen;
    const mins = String(state.mins);
    $('set-mins').textContent = mins;
    $('run-mins').textContent = mins;
    $('done-mins').textContent = mins;

    for (const b of grid.querySelectorAll('[role="radio"]')) {
      const on = Number(b.dataset.mins) === state.mins;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const b of toneRow.querySelectorAll('[role="radio"]')) {
      const on = b.dataset.tone === state.tone;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }

    if (state.screen === 'run') {
      $('ends-at').textContent = clockStr(new Date(state.endAt));
      $('run-meta').textContent = `${state.mins} min · ends ${clockStr(new Date(state.endAt))}`;
      renderRun();
    }
    app.dataset.theme = state.theme;
    app.classList.add('min');
    const theme = THEMES.find((t) => t.id === state.theme);
    themeMeta.setAttribute('content', state.screen === 'done' && state.theme !== 'night' ? '#ec3013' : theme.ground);
    for (const b of document.querySelectorAll('#theme-list [role="radio"]')) {
      b.setAttribute('aria-checked', String(b.dataset.theme === state.theme));
    }
    for (const b of document.querySelectorAll('#sheet-tones [role="radio"]')) {
      b.setAttribute('aria-checked', String(b.dataset.tone === state.tone));
    }
    if (state.screen !== 'run') document.title = 'Meditation';
    renderRinging();
  }

  // ── settings sheet ─────────────────────────────────────────────────────
  function optRow(name, desc) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'opt-row'; b.setAttribute('role', 'radio');
    const mark = document.createElement('span'); mark.className = 'opt-mark'; mark.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span'); text.className = 'opt-text';
    const n = document.createElement('span'); n.className = 'opt-name'; n.textContent = name; text.appendChild(n);
    if (desc) { const d = document.createElement('span'); d.className = 'opt-desc'; d.textContent = desc; text.appendChild(d); }
    b.append(mark, text);
    return b;
  }
  function buildSheet() {
    for (const t of THEMES) {
      const b = optRow(t.name, t.desc);
      b.dataset.theme = t.id;
      b.addEventListener('click', () => { state.theme = t.id; save(); render(); });
      $('theme-list').appendChild(b);
    }
    for (const t of TONES) {
      const b = optRow(t[0].toUpperCase() + t.slice(1));
      b.dataset.tone = t;
      b.addEventListener('click', () => pickTone(t));
      $('sheet-tones').appendChild(b);
    }
  }
  function openSheet() { $('sheet').hidden = false; $('sheet-close').focus(); }
  function closeSheet() { $('sheet').hidden = true; $('settings-btn').focus(); }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });

  // ── boot ────────────────────────────────────────────────────────────────
  buildControls();
  buildSheet();
  $('settings-btn').addEventListener('click', openSheet);
  $('sheet-close').addEventListener('click', closeSheet);
  $('sheet-scrim').addEventListener('click', closeSheet);
  $('start-btn').addEventListener('click', start);
  $('end-btn').addEventListener('click', endSession);
  $('replay-btn').addEventListener('click', () => (isRinging() ? stopRinging() : playToneNow(state.tone)));
  $('done-btn').addEventListener('click', done);

  load();
  render();
  if (state.screen === 'run') startTicking();   // restored after a reload

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  // test hook
  window.__meditation = { state, buildSessionWav, renderTone, toneLength };
})();
