// =====================================================================
// DJ MIXER — Virtual Deck
// 2 decks, crossfader, EQ, sync, scratch, file upload + YouTube metadata
// =====================================================================

const $ = (id) => document.getElementById(id);

const toast = (msg, type = '') => {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast' + (type ? ' toast--' + type : '');
  el.hidden = false;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.hidden = true; }, 2500);
};

// =====================================================================
// STATE
// =====================================================================
let audioCtx = null;
let masterGain = null;
let masterAnalyser = null;
let crossfaderValue = 0.5; // 0=A, 1=B
let lastBpmA = null;
let lastBpmB = null;
let syncEnabled = true;

const decks = {
  A: makeDeck('A'),
  B: makeDeck('B'),
};

function makeDeck(id) {
  return {
    id,
    audio: null,         // HTMLAudioElement
    buffer: null,        // AudioBuffer
    source: null,        // AudioBufferSourceNode (for graph mode)
    gainNode: null,
    panNode: null,
    analyser: null,
    eqHi: null,
    eqMid: null,
    eqLo: null,
    eqGain: null,
    isPlaying: false,
    volume: 0.8,
    eq: { hi: 0, mid: 0, lo: 0, gain: 0.8 },
    tempo: 0,            // -50 to +50
    cuePoint: 0,
    bpm: null,
    duration: 0,
    title: 'Sin pista',
    fileName: '',
    isScratching: false,
    scratchStartAngle: 0,
    rotation: 0,
  };
}

function getCtx() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = 0.9;
    masterAnalyser = audioCtx.createAnalyser();
    masterAnalyser.fftSize = 256;
    masterGain.connect(masterAnalyser);
    masterAnalyser.connect(audioCtx.destination);
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

// =====================================================================
// DECK INITIALIZATION
// =====================================================================
function initDeckGraph(deck) {
  const ctx = getCtx();
  if (deck.gainNode) {
    try { deck.gainNode.disconnect(); } catch(e) {}
  }
  deck.gainNode = ctx.createGain();
  deck.gainNode.gain.value = deck.eq.gain;
  deck.analyser = ctx.createAnalyser();
  deck.analyser.fftSize = 256;
  // EQ (3 bands + gain)
  deck.eqHi = ctx.createBiquadFilter();
  deck.eqHi.type = 'highshelf';
  deck.eqHi.frequency.value = 3200;
  deck.eqHi.gain.value = deck.eq.hi;
  deck.eqMid = ctx.createBiquadFilter();
  deck.eqMid.type = 'peaking';
  deck.eqMid.frequency.value = 1000;
  deck.eqMid.Q.value = 0.5;
  deck.eqMid.gain.value = deck.eq.mid;
  deck.eqLo = ctx.createBiquadFilter();
  deck.eqLo.type = 'lowshelf';
  deck.eqLo.frequency.value = 320;
  deck.eqLo.gain.value = deck.eq.lo;
  // Chain: source → eqLo → eqMid → eqHi → gain → analyser → master
  deck.eqLo.connect(deck.eqMid);
  deck.eqMid.connect(deck.eqHi);
  deck.eqHi.connect(deck.gainNode);
  deck.gainNode.connect(deck.analyser);
  deck.analyser.connect(masterGain);
}

function applyDeckVolume(deck) {
  if (!deck.gainNode) return;
  const c = deck.id === 'A' ? 1 - crossfaderValue : crossfaderValue;
  // Equal-power-ish: sqrt for smoother crossfade
  const effective = deck.eq.gain * Math.sqrt(c);
  deck.gainNode.gain.setTargetAtTime(effective, audioCtx.currentTime, 0.01);
}

function applyCrossfader() {
  applyDeckVolume(decks.A);
  applyDeckVolume(decks.B);
}

// =====================================================================
// FILE LOADING
// =====================================================================
async function loadFile(deckId, file) {
  const deck = decks[deckId];
  const ctx = getCtx();
  toast(`⏳ Cargando ${file.name}...`);
  try {
    const arrayBuffer = await file.arrayBuffer();
    const buffer = await ctx.decodeAudioData(arrayBuffer);
    deck.buffer = buffer;
    deck.duration = buffer.duration;
    deck.title = file.name.replace(/\.[^.]+$/, '');
    deck.fileName = file.name;
    $(`deck${deckId}_title`).textContent = deck.title;
    drawWaveform(deck);
    // Try to detect BPM
    deck.bpm = await detectBpm(buffer);
    updateBpmDisplay();
    toast(`✅ "${deck.title}" cargado` + (deck.bpm ? ` (${deck.bpm} BPM)` : ''), 'success');
  } catch(err) {
    toast('Error: ' + err.message, 'error');
  }
}

// =====================================================================
// YOUTUBE METADATA (noembed.com — always works)
// =====================================================================
async function fetchYouTubeMeta(url) {
  // Use noembed.com which always returns CORS-friendly JSON metadata
  const r = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(url)}`);
  if (!r.ok) throw new Error('No se pudo obtener info');
  return r.json();
}

// =====================================================================
// PLAYBACK
// =====================================================================
function playDeck(deckId) {
  const deck = decks[deckId];
  if (!deck.buffer) { toast('Carga un audio primero', 'error'); return; }
  const ctx = getCtx();
  // Stop existing source
  if (deck.source) {
    try { deck.source.stop(); } catch(e) {}
    deck.source = null;
  }
  // Build new source from current time
  initDeckGraph(deck);
  const source = ctx.createBufferSource();
  source.buffer = deck.buffer;
  const tempoMul = Math.pow(2, deck.tempo / 12); // tempo range: ±50% = ±1 octave
  source.playbackRate.value = tempoMul;
  source.connect(deck.eqLo);
  // Start from current position
  const offset = deck.audio ? deck.audio.currentTime : 0;
  source.start(0, offset % deck.buffer.duration);
  deck.source = source;
  deck.isPlaying = true;
  $(`play${deckId}`).classList.add('is-playing');
  $(`jog${deckId}`).classList.add('jogwheel--spinning');
  $(`jog${deckId}`).classList.remove('jogwheel--scratch');
  source.onended = () => {
    if (deck.source === source) {
      deck.isPlaying = false;
      $(`play${deckId}`).classList.remove('is-playing');
      $(`jog${deckId}`).classList.remove('jogwheel--spinning');
    }
  };
  applyDeckVolume(deck);
  drawWaveform(deck);
}

function pauseDeck(deckId) {
  const deck = decks[deckId];
  if (deck.source) {
    try { deck.source.stop(); } catch(e) {}
    deck.source = null;
  }
  deck.isPlaying = false;
  $(`play${deckId}`).classList.remove('is-playing');
  $(`jog${deckId}`).classList.remove('jogwheel--spinning');
}

function togglePlay(deckId) {
  const deck = decks[deckId];
  if (deck.isPlaying) pauseDeck(deckId);
  else playDeck(deckId);
}

function cueDeck(deckId) {
  const deck = decks[deckId];
  if (deck.isPlaying) {
    pauseDeck(deckId);
  } else {
    // Set cue point at current position
    deck.cuePoint = 0;
  }
  // Re-trigger from cue
  if (deck.buffer) {
    playDeck(deckId);
  }
}

// =====================================================================
// WAVEFORM DRAWING
// =====================================================================
function drawWaveform(deck) {
  const canvas = $(`wave${deck.id}`);
  if (!canvas) return;
  const ctx2d = canvas.getContext('2d');
  canvas.width = canvas.offsetWidth * window.devicePixelRatio;
  canvas.height = canvas.offsetHeight * window.devicePixelRatio;
  ctx2d.scale(window.devicePixelRatio, window.devicePixelRatio);
  const w = canvas.offsetWidth;
  const h = canvas.offsetHeight;
  ctx2d.clearRect(0, 0, w, h);
  // Background grid
  ctx2d.fillStyle = '#0a0a14';
  ctx2d.fillRect(0, 0, w, h);
  ctx2d.strokeStyle = 'rgba(255, 255, 255, 0.04)';
  ctx2d.lineWidth = 1;
  for (let x = 0; x < w; x += 40) {
    ctx2d.beginPath();
    ctx2d.moveTo(x, 0);
    ctx2d.lineTo(x, h);
    ctx2d.stroke();
  }
  if (!deck.buffer) {
    ctx2d.fillStyle = 'rgba(255, 255, 255, 0.2)';
    ctx2d.font = '11px Inter';
    ctx2d.textAlign = 'center';
    ctx2d.fillText('Carga un audio para ver el waveform', w / 2, h / 2);
    return;
  }
  // Waveform
  const data = deck.buffer.getChannelData(0);
  const samples = data.length;
  const step = Math.max(1, Math.floor(samples / w));
  const color = deck.id === 'A' ? '#ff2e63' : '#00fff0';
  ctx2d.fillStyle = color;
  ctx2d.globalAlpha = 0.6;
  for (let x = 0; x < w; x++) {
    let min = 1, max = -1;
    for (let j = 0; j < step; j++) {
      const i = x * step + j;
      if (i < samples) {
        const v = data[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    const y1 = (1 - (max + 1) / 2) * h;
    const y2 = (1 - (min + 1) / 2) * h;
    ctx2d.fillRect(x, y1, 1, Math.max(1, y2 - y1));
  }
  ctx2d.globalAlpha = 1;
  // Markers cada 10s
  ctx2d.fillStyle = 'rgba(255, 255, 255, 0.3)';
  ctx2d.font = '9px JetBrains Mono';
  for (let s = 10; s < deck.duration; s += 10) {
    const x = (s / deck.duration) * w;
    ctx2d.fillText(formatTime(s), x + 2, 10);
  }
  updatePlayhead(deck);
}

function updatePlayhead(deck) {
  const ph = $(`playhead${deck.id}`);
  const time = $(`time${deck.id}`);
  if (!ph || !time) return;
  let current = 0;
  if (deck.isPlaying && deck.source) {
    // Elapsed time = (now - startTime) * playbackRate
    const ctx = getCtx();
    const elapsed = ctx.currentTime - deck.source._startCtxTime || 0;
    current = (elapsed * deck.source.playbackRate.value) % deck.duration;
  }
  if (deck.buffer) {
    const pct = Math.min(1, current / deck.duration);
    ph.style.left = (pct * ph.parentElement.offsetWidth) + 'px';
    time.textContent = formatTime(current) + ' / ' + formatTime(deck.duration);
  }
}

function formatTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

// =====================================================================
// EQ KNOBS
// =====================================================================
function bindKnobs() {
  document.querySelectorAll('.knob').forEach(knob => {
    const deckId = knob.dataset.eq;
    const band = knob.dataset.band;
    const deck = decks[deckId];
    const min = band === 'hi' || band === 'mid' || band === 'lo' ? -24 : 0;
    const max = band === 'hi' || band === 'mid' || band === 'lo' ? 24 : 1.2;
    let val = deck.eq[band];
    setKnobAngle(knob, val, min, max);
    knob.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const startVal = val;
      const onMove = (ev) => {
        const dy = startY - ev.clientY;
        val = Math.max(min, Math.min(max, startVal + dy / 2));
        deck.eq[band] = val;
        setKnobAngle(knob, val, min, max);
        applyEq(deck, band);
        if (band === 'gain') applyDeckVolume(deck);
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  });
}

function setKnobAngle(knob, val, min, max) {
  const norm = (val - min) / (max - min); // 0..1
  const angle = -135 + norm * 270; // -135 to +135
  knob.querySelector('.knob__indicator').style.transform = `translateX(-50%) rotate(${angle}deg)`;
}

function applyEq(deck, band) {
  if (!deck.eqHi) return;
  if (band === 'hi') deck.eqHi.gain.value = deck.eq.hi;
  if (band === 'mid') deck.eqMid.gain.value = deck.eq.mid;
  if (band === 'lo') deck.eqLo.gain.value = deck.eq.lo;
}

// =====================================================================
// FADERS
// =====================================================================
function bindFaders() {
  document.querySelectorAll('.fader-vert').forEach(fader => {
    const deckId = fader.dataset.fader;
    const handle = fader.querySelector('.fader-vert__handle');
    fader.addEventListener('mousedown', (e) => startFaderDrag(e, deckId, fader, handle));
  });
  // Channel fader
  const cf = document.querySelector('.crossfader__track');
  const cfh = $('crossfaderHandle');
  cf.addEventListener('mousedown', (e) => startCrossfaderDrag(e, cf, cfh));
}

function startFaderDrag(e, deckId, fader, handle) {
  e.preventDefault();
  const rect = fader.getBoundingClientRect();
  const onMove = (ev) => {
    const ratio = 1 - Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    decks[deckId].volume = ratio;
    handle.style.bottom = (ratio * 100) + '%';
    applyDeckVolume(decks[deckId]);
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

function startCrossfaderDrag(e, track, handle) {
  e.preventDefault();
  const rect = track.getBoundingClientRect();
  const onMove = (ev) => {
    crossfaderValue = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    handle.style.left = (crossfaderValue * 100) + '%';
    applyCrossfader();
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

// =====================================================================
// JOG WHEEL (scratch)
// =====================================================================
function bindJogWheels() {
  ['A', 'B'].forEach(id => {
    const wheel = $(`jog${id}`);
    const deck = decks[id];
    let center = null;
    let lastAngle = 0;
    let lastTime = performance.now();
    let isDown = false;
    let scratchSpeed = 0;
    let startSpeed = 0;
    let vinyl = wheel.querySelector('.jogwheel__vinyl');

    function getAngle(ev) {
      const r = wheel.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      return Math.atan2(ev.clientY - cy, ev.clientX - cx);
    }
    wheel.addEventListener('mousedown', (e) => {
      e.preventDefault();
      isDown = true;
      lastAngle = getAngle(e);
      lastTime = performance.now();
      startSpeed = scratchSpeed = 0;
      wheel.classList.add('jogwheel--scratch');
      vinyl.style.transition = 'none';
    });
    document.addEventListener('mousemove', (e) => {
      if (!isDown) return;
      const angle = getAngle(e);
      let delta = angle - lastAngle;
      if (delta > Math.PI) delta -= 2 * Math.PI;
      if (delta < -Math.PI) delta += 2 * Math.PI;
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      if (dt > 0) {
        // delta está en radianes, normalizado a -PI..PI
        // Rotación proporcional a delta
        deck.rotation += delta;
        vinyl.style.transform = `rotate(${deck.rotation}rad)`;
        // Scratch = adjust playback rate momentarily
        const scratchRate = delta / dt * 2; // heurística
        if (deck.source) {
          const baseRate = Math.pow(2, deck.tempo / 12);
          deck.source.playbackRate.value = baseRate + scratchRate;
        }
        scratchSpeed = scratchRate;
      }
      lastAngle = angle;
      lastTime = now;
    });
    document.addEventListener('mouseup', () => {
      if (!isDown) return;
      isDown = false;
      wheel.classList.remove('jogwheel--scratch');
      // Restore tempo-based rate
      if (deck.source) {
        deck.source.playbackRate.value = Math.pow(2, deck.tempo / 12);
      }
    });
  });
}

// Continuous rotation animation when playing
function animateJogWheels() {
  ['A', 'B'].forEach(id => {
    const deck = decks[id];
    const wheel = $(`jog${id}`);
    if (deck.isPlaying && !wheel.classList.contains('jogwheel--scratch')) {
      // Slow continuous rotation tied to playback
      deck.rotation += 0.005;
      const vinyl = wheel.querySelector('.jogwheel__vinyl');
      vinyl.style.transform = `rotate(${deck.rotation}rad)`;
    }
  });
  requestAnimationFrame(animateJogWheels);
}

// =====================================================================
// SYNC BPM
// =====================================================================
function syncDeck(targetId, sourceId) {
  const source = decks[sourceId];
  const target = decks[targetId];
  if (!source.bpm || !target.bpm) {
    toast(`No se puede sincronizar: falta BPM`, 'error');
    return;
  }
  // Ajustar tempo del target para igualar BPM del source
  const ratio = source.bpm / target.bpm;
  // tempo% = (ratio - 1) * 100
  // Cada unidad de tempo = +1 semitono = +5.946% de rate
  // Entonces si queremos rate = ratio, semitonos = log2(ratio) * 12
  const semitones = Math.log2(ratio) * 12;
  const tempoPct = Math.max(-50, Math.min(50, semitones));
  target.tempo = tempoPct;
  $(`tempo${target.id}`).value = tempoPct;
  $(`tempo${target.id}Val`).textContent = (tempoPct >= 0 ? '+' : '') + tempoPct.toFixed(1) + '%';
  // Si está sonando, aplicar inmediatamente
  if (target.source) {
    target.source.playbackRate.value = Math.pow(2, tempoPct / 12);
  }
  toast(`🔄 Deck ${target.id} sincronizado a ${source.bpm} BPM (${tempoPct.toFixed(1)}%)`, 'success');
}

function updateBpmDisplay() {
  const a = decks.A.bpm ? decks.A.bpm.toFixed(0) : '--';
  const b = decks.B.bpm ? decks.B.bpm.toFixed(0) : '--';
  $('globalBpmVal').textContent = a + ' / ' + b;
}

// =====================================================================
// BPM DETECTION (simple peak detection)
// =====================================================================
async function detectBpm(buffer) {
  try {
    const ctx = getCtx();
    // Offline analysis
    const offline = new OfflineAudioContext(1, buffer.length, buffer.sampleRate);
    const src = offline.createBufferSource();
    src.buffer = buffer;
    const filt = offline.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 150;
    src.connect(filt);
    filt.connect(offline.destination);
    src.start();
    const rendered = await offline.startRendering();
    const data = rendered.getChannelData(0);
    // Energy-based onset detection
    const windowSize = 1024;
    const energies = [];
    for (let i = 0; i < data.length; i += windowSize) {
      let sum = 0;
      for (let j = i; j < i + windowSize && j < data.length; j++) {
        sum += data[j] * data[j];
      }
      energies.push(sum);
    }
    // Find peaks
    const peaks = [];
    for (let i = 1; i < energies.length - 1; i++) {
      if (energies[i] > energies[i - 1] * 1.3 && energies[i] > energies[i + 1] * 1.3) {
        peaks.push(i);
      }
    }
    if (peaks.length < 4) return null;
    // Compute intervals
    const intervals = [];
    for (let i = 1; i < peaks.length; i++) {
      intervals.push(peaks[i] - peaks[i - 1]);
    }
    // Histogram of intervals
    const counts = {};
    intervals.forEach(iv => {
      if (iv > 5 && iv < 100) {
        const rounded = Math.round(iv / 2) * 2;
        counts[rounded] = (counts[rounded] || 0) + 1;
      }
    });
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (sorted.length === 0) return null;
    const bestInterval = parseFloat(sorted[0][0]);
    // Convert: each window = 1024 samples at sampleRate
    const secondsPerBeat = (bestInterval * windowSize) / buffer.sampleRate;
    const bpm = 60 / secondsPerBeat;
    if (bpm < 60 || bpm > 200) return Math.round(bpm);
    return Math.round(bpm);
  } catch(e) {
    return null;
  }
}

// =====================================================================
// VU METERS
// =====================================================================
function updateVUMeters() {
  ['A', 'B'].forEach(id => {
    const deck = decks[id];
    const el = $(`vu${id}`);
    if (!el || !deck.analyser) return;
    const bar = el.querySelector('.vu__bar');
    const buf = new Uint8Array(deck.analyser.frequencyBinCount);
    deck.analyser.getByteTimeDomainData(buf);
    let rms = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      rms += v * v;
    }
    rms = Math.sqrt(rms / buf.length);
    bar.style.width = Math.min(100, rms * 200) + '%';
  });
  // Master
  if (masterAnalyser) {
    const bar = $('vuM').querySelector('.vu__bar');
    const buf = new Uint8Array(masterAnalyser.frequencyBinCount);
    masterAnalyser.getByteTimeDomainData(buf);
    let rms = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      rms += v * v;
    }
    rms = Math.sqrt(rms / buf.length);
    bar.style.width = Math.min(100, rms * 200) + '%';
  }
}

// =====================================================================
// EVENT WIRING
// =====================================================================
document.querySelectorAll('.deck__loadbtn').forEach(btn => {
  btn.addEventListener('click', () => {
    const deck = btn.dataset.load;
    const type = btn.dataset.type;
    if (type === 'file') {
      $(`file${deck}`).click();
    } else {
      $('ytModal').hidden = false;
      $('ytModal').style.display = 'flex';
      $('ytUrl').dataset.target = deck;
      $('ytUrl').focus();
    }
  });
});

['A', 'B'].forEach(id => {
  $(`file${id}`).addEventListener('change', (e) => {
    if (e.target.files[0]) loadFile(id, e.target.files[0]);
    e.target.value = '';
  });
  $(`play${id}`).addEventListener('click', () => togglePlay(id));
  $(`cue${id}`).addEventListener('click', () => cueDeck(id));
  $(`sync${id}`).addEventListener('click', () => {
    if (id === 'A') syncDeck('A', 'B');
    else syncDeck('B', 'A');
  });
  $(`tempo${id}`).addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    decks[id].tempo = v;
    $(`tempo${id}Val`).textContent = (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
    if (decks[id].source) {
      decks[id].source.playbackRate.value = Math.pow(2, v / 12);
    }
  });
  $(`mute${id}`).addEventListener('click', (e) => {
    decks[id].volume = decks[id].volume > 0 ? 0 : 0.8;
    e.target.classList.toggle('is-on', decks[id].volume === 0);
    applyDeckVolume(decks[id]);
  });
});

// Helper para cerrar modales: ESC + click en overlay + botón X
// FIX: el atributo [hidden] es sobrescrito por .modal { display: flex }.
// Usamos style.display = 'none' inline (mayor prioridad que CSS class).
function setupModal(modalId, closeBtnId) {
  const modal = $(modalId);
  const closeBtn = $(closeBtnId);
  if (!modal) return;
  const close = () => {
    modal.hidden = true;
    modal.style.display = 'none';
  };
  const open = () => {
    modal.hidden = false;
    modal.style.display = 'flex';
  };
  if (closeBtn) closeBtn.addEventListener('click', (e) => { e.stopPropagation(); close(); });
  // Click en el overlay (fuera del .modal__content) cierra
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  return { close, open, modal };
}
const helpModalCtrl = setupModal('helpModal', 'helpClose');
const ytModalCtrl = setupModal('ytModal', 'ytClose');
$('btnHelp').addEventListener('click', () => { helpModalCtrl.open(); });
// ESC cierra cualquier modal abierto
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('helpModal').hidden = true; $('helpModal').style.display = 'none';
    $('ytModal').hidden = true; $('ytModal').style.display = 'none';
  }
});
$('ytFetch').addEventListener('click', async () => {
  const url = $('ytUrl').value.trim();
  const target = $('ytUrl').dataset.target || 'A';
  if (!url) return toast('Pega una URL', 'error');
  try {
    const meta = await fetchYouTubeMeta(url);
    if (meta.error) throw new Error(meta.error);
    $('ytResult').innerHTML = `
      <img src="${meta.thumbnail_url}" alt="">
      <div class="yt-result__info">
        <p class="yt-result__title">${meta.title}</p>
        <p class="yt-result__author">${meta.author_name || ''}</p>
        <p class="yt-result__hint">💡 Para usar en el mixer, descarga el audio con <code style="background:#0a0a14;padding:1px 4px;border-radius:3px;">yt-dlp -x --audio-format mp3 "URL"</code> y súbelo con "📁 Archivo"</p>
      </div>
    `;
    $('ytResult').classList.add('is-visible');
    // Cargar nombre al deck
    decks[target].title = meta.title;
    $(`deck${target}_title`).textContent = meta.title + ' (descarga el audio)';
    toast(`✅ Cargado: ${meta.title}`, 'success');
  } catch(err) {
    toast('Error: ' + err.message, 'error');
  }
});

// (Los modales ya están wireados por setupModal arriba)

// Drag & drop global
['dragover', 'dragenter'].forEach(evt => {
  document.body.addEventListener(evt, e => e.preventDefault());
});
document.body.addEventListener('drop', e => {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (file && file.type.startsWith('audio/')) {
    // Cargar al último deck seleccionado o A por default
    const target = state.lastSelectedDeck || 'A';
    loadFile(target, file);
  }
});

// Track which deck is "selected" for drag/drop
const state = { lastSelectedDeck: 'A' };
document.querySelectorAll('.deck').forEach(deck => {
  deck.addEventListener('click', () => { state.lastSelectedDeck = deck.dataset.deck; });
});

// Keyboard shortcuts
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'KeyA') { e.preventDefault(); togglePlay('A'); }
  if (e.code === 'KeyB') { e.preventDefault(); togglePlay('B'); }
  if (e.code === 'KeyQ') { e.preventDefault(); cueDeck('A'); }
  if (e.code === 'KeyW') { e.preventDefault(); cueDeck('B'); }
  if (e.code === 'Digit1') { e.preventDefault(); syncDeck('A', 'B'); }
  if (e.code === 'Digit2') { e.preventDefault(); syncDeck('B', 'A'); }
  if (e.code === 'Space') {
    e.preventDefault();
    // Play both if neither, pause both if any playing
    const anyPlaying = decks.A.isPlaying || decks.B.isPlaying;
    if (anyPlaying) { pauseDeck('A'); pauseDeck('B'); }
    else { playDeck('A'); playDeck('B'); }
  }
  if (e.code === 'KeyX') {
    e.preventDefault();
    crossfaderValue = crossfaderValue < 0.5 ? 1 : 0;
    $('crossfaderHandle').style.left = (crossfaderValue * 100) + '%';
    applyCrossfader();
  }
});

// Resize waveform on window resize
window.addEventListener('resize', () => {
  if (decks.A.buffer) drawWaveform(decks.A);
  if (decks.B.buffer) drawWaveform(decks.B);
});

// =====================================================================
// INIT
// =====================================================================
bindKnobs();
bindFaders();
bindJogWheels();
applyCrossfader();
drawWaveform(decks.A);
drawWaveform(decks.B);

// Animation loop for VU + playhead
function loop() {
  updateVUMeters();
  if (decks.A.buffer) updatePlayhead(decks.A);
  if (decks.B.buffer) updatePlayhead(decks.B);
  requestAnimationFrame(loop);
}
animateJogWheels();
loop();

toast('🎧 DJ Mixer lista — carga un audio en cada deck', 'success');
