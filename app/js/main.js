// Echo frame labeller: ties together the clip list, the player, the labelling stage and downloads.

import { Player } from './player.js';
import { Stage } from './stage.js';
import { Ruler } from './ruler.js';
import { ClipBar } from './clipbar.js';
import { openClip, cancelConversion, isPictureFile } from './sources/index.js';
import { Board, CANVAS_SHAPES } from './sources/board.js';
import { LabelStore, COLORS, BOX_DEFAULT, drawAnnotations, unitOf, textRect } from './annotations.js';
import { carryLabels } from './canvas-labels.js';
import { renderLabelled, toPng, download, frameFileName, makeZip, baseName } from './export.js';
import { saveMp4, planMp4, mp4FileName, wasStopped } from './video-export.js';

const $ = (id) => document.getElementById(id);

const el = {
  openBtn: $('open-btn'),
  openBtn2: $('open-btn-2'),
  sampleBtn: $('sample-btn'),
  fileInput: $('file-input'),
  facts: $('facts'),
  factSize: $('fact-size'),
  factFps: $('fact-fps'),
  factLength: $('fact-length'),
  factKind: $('fact-kind'),
  trimStart: $('trim-start'),
  trimEnd: $('trim-end'),
  trimNow: $('trim-now'),
  trimClear: $('trim-clear'),
  mp4Lead: $('mp4-lead'),
  problemTitle: $('problem-title'),
  tools: $('tools'),
  swatches: $('swatches'),
  sizes: $('sizes'),
  boxToggle: $('box-toggle'),
  fillColor: $('fill-color'),
  fillClear: $('fill-clear'),
  fillClearValue: $('fill-clear-value'),
  undoBtn: $('undo-btn'),
  redoBtn: $('redo-btn'),
  deleteBtn: $('delete-btn'),
  canvasBar: $('canvas-bar'),
  canvasSize: $('canvas-size'),
  canvasFit: $('canvas-fit'),
  canvasTidy: $('canvas-tidy'),
  tileTools: $('tile-tools'),
  tileName: $('tile-name'),
  tileFront: $('tile-front'),
  tileRemove: $('tile-remove'),
  videoSliders: $('video-sliders'),
  stage: $('stage'),
  view: $('view'),
  editor: $('text-editor'),
  empty: $('empty'),
  veil: $('veil'),
  veilText: $('veil-text'),
  problem: $('problem'),
  problemText: $('problem-text'),
  problemAdvice: $('problem-advice'),
  problemDetails: $('problem-details'),
  problemDetail: $('problem-detail'),
  retryBtn: $('retry-btn'),
  hint: $('hint'),
  ruler: $('ruler'),
  prevBtn: $('prev-btn'),
  playBtn: $('play-btn'),
  nextBtn: $('next-btn'),
  counterNow: $('counter-now'),
  counterOf: $('counter-of'),
  speed: $('speed'),
  loopToggle: $('loop-toggle'),
  downloadBtn: $('download-btn'),
  mp4Btn: $('mp4-btn'),
  mp4Dialog: $('mp4-dialog'),
  mp4Options: $('mp4-options'),
  mp4Labels: $('mp4-labels'),
  mp4LabelsNote: $('mp4-labels-note'),
  mp4Hold: $('mp4-hold'),
  mp4Speed: $('mp4-speed'),
  mp4Summary: $('mp4-summary'),
  mp4Progress: $('mp4-progress'),
  mp4Bar: $('mp4-bar'),
  mp4ProgressText: $('mp4-progress-text'),
  mp4Error: $('mp4-error'),
  mp4Cancel: $('mp4-cancel'),
  mp4Save: $('mp4-save'),
  clipList: $('clip-list'),
  clipsEmpty: $('clips-empty'),
  frameList: $('frame-list'),
  framesEmpty: $('frames-empty'),
  zipBtn: $('zip-btn'),
  dropVeil: $('drop-veil'),
  dropVeilText: $('drop-veil-text'),
  toast: $('toast'),
};

const state = {
  // { id, file, name, picture, source, labels, thumbs, lastFrame, unsaved, error, trim }
  // `picture` marks a picture file (one frame). `trim` is the part kept for playing and for
  // Save as MP4: null, or { start, end } with only what was set by hand (see trimOf).
  // A canvas of several videos is one of these too: it has `board` (which is also its source) and no file.
  clips: [],
  current: null,
  tool: 'arrow',
  // box / boxColor / boxAlpha describe the fill behind text labels (alpha 1 is solid)
  style: { color: COLORS[0].value, size: 'm', box: true, boxColor: BOX_DEFAULT.color, boxAlpha: BOX_DEFAULT.alpha },
  loadToken: 0,
  taughtDrawing: false,
  taughtTrim: false,
  taughtVideoTrim: false,
  saving: null, // AbortController while an MP4 is being written
};

const player = new Player();

const stage = new Stage({
  host: el.stage,
  canvas: el.view,
  editor: el.editor,
  app: {
    labels: () => (state.current ? state.current.labels : null),
    board: () => state.current?.board || null,
    unit: () => (state.current?.source ? unitOf(state.current.source) : 0),
    tool: () => state.tool,
    style: () => state.style,
    playing: () => player.playing,
    moving: () => player.moving,
    pause: () => player.pause(),
    hint: (text) => hint(text),
    onChange: (frame) => labelsChanged(frame),
    onSelection: (item) => selectionChanged(item),
    // a video on a canvas was selected, is being dragged, was let go, or the drag was called off
    onTile: () => {
      updateCanvasBar();
      updateDelete();
      syncVideoSliders();
    },
    onTileMoving: () => {
      carryLabels(state.current.labels, state.current.board); // the labels on the video follow it
      player.refresh();
    },
    onLayout: () => layoutEdited(),
    revertLayout: () => {
      state.current?.labels.revert();
      player.refresh();
    },
    removeTile: (id) => removeFromCanvas(id),
  },
});

const ruler = new Ruler(el.ruler, {
  onScrub: (frame, phase) => {
    if (phase === 'start') player.pause();
    player.seek(frame);
  },
  // A trim handle is being dragged: the picture shows the frame where the cut is.
  onTrim: (which, frame, phase) => {
    const clip = state.current;
    if (!clip?.source) return;
    if (phase === 'start') {
      stage.commitEditor();
      player.pause();
    }
    setTrim(clip, which === 'start' ? { start: frame } : { end: frame });
    player.seek(frame);
    if (phase === 'end') teachTrim();
  },
});

/* ---------- small helpers ---------- */

let toastTimer = 0;
function toast(text, { error = false } = {}) {
  el.toast.textContent = text;
  el.toast.classList.toggle('is-error', error);
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.toast.hidden = true), error ? 7000 : 3200);
}

let hintTimer = 0;
function hint(text) {
  clearTimeout(hintTimer);
  if (!text) {
    el.hint.hidden = true;
    return;
  }
  el.hint.textContent = text;
  el.hint.hidden = false;
  hintTimer = setTimeout(() => (el.hint.hidden = true), 9000);
}

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function trimNumber(x, places = 2) {
  return String(Number(x.toFixed(places)));
}

function fileSize(bytes) {
  return bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${trimNumber(bytes / 1e6, 1)} MB`;
}

/* ---------- opening clips ---------- */

/** "2 pictures", "3 clips" or "4 files": what a handful of entries of the list are. */
function countOf(clips, videoWord = 'video') {
  const pictures = clips.filter((c) => c.picture).length;
  if (pictures === clips.length) return plural(pictures, 'picture');
  return pictures ? plural(clips.length, 'file') : plural(clips.length, videoWord);
}

/**
 * Adds video and picture files to the list and returns their entries.
 * @param {{ open?: boolean }} [o] open the first one on its own (the usual thing); false just lists them
 */
function addFiles(fileList, { open = true } = {}) {
  if (el.mp4Dialog.open) return []; // one thing at a time: finish or close the Save as MP4 box first
  const files = [...fileList];
  const added = [];
  let skipped = 0;
  let first = null;
  for (const file of files) {
    if (/^(text|audio)\//.test(file.type) || file.type === 'application/pdf') {
      skipped++;
      continue;
    }
    let clip = state.clips.find(
      (c) => c.file && c.file.name === file.name && c.file.size === file.size && c.file.lastModified === file.lastModified,
    );
    if (!clip) {
      clip = {
        id: `c${state.clips.length + 1}`,
        file,
        name: file.name,
        picture: isPictureFile(file),
        source: null,
        labels: new LabelStore(),
        thumbs: new Map(),
        lastFrame: 0,
        unsaved: new Set(),
        error: null,
        trim: null,
      };
      state.clips.push(clip);
    }
    first = first || clip;
    if (!added.includes(clip)) added.push(clip);
  }
  if (skipped) toast(`${plural(skipped, 'file')} skipped: not a video clip or a picture`, { error: !first });
  if (first && open) selectClip(first);
  else renderClipList();
  return added;
}

async function selectClip(clip, { force = false } = {}) {
  if (!force && state.current === clip && (clip.source || clip.error)) return;
  const token = ++state.loadToken;
  cancelConversion();

  const prev = state.current;
  stage.reset(); // finishes any text being typed while the old clip is still current
  if (prev && prev !== clip) {
    if (prev.source) prev.lastFrame = player.frame;
    prev.source?.release?.();
  }
  player.setSource(null);
  ruler.setClip(0);
  state.current = clip;
  clip.error = null;
  hint('');
  el.empty.hidden = true;
  el.problem.hidden = true;
  el.veilText.textContent = clip.picture ? 'Reading the picture…' : 'Reading the clip…';
  el.veil.hidden = false;
  refreshAll();

  try {
    if (!clip.source) {
      clip.source = await openClip(clip.file, {
        onStatus: (text) => {
          if (token === state.loadToken) el.veilText.textContent = text;
        },
      });
    }
  } catch (err) {
    if (token !== state.loadToken) return;
    console.error(err);
    clip.error = err?.message || String(err);
    clip.errorDetail = err?.detail || '';
    clip.errorIsAdvice = !!err?.isAdvice;
    showProblem(clip);
    refreshAll();
    return;
  }
  if (token !== state.loadToken) return;

  el.veil.hidden = true;
  clip.source.shareMemory?.(1); // a clip on its own has all the memory; a canvas splits it between its videos
  const start = Math.min(clip.lastFrame, clip.source.frameCount - 1);
  player.setSource(clip.source, start);
  ruler.setClip(clip.source.frameCount);
  ruler.setMarks(clip.labels.frames());
  ruler.setFrame(start);
  refreshAll();
  if (clip.source.truncated) {
    toast(`Only the first ${clip.source.frameCount} frames of this clip were loaded.`);
  }
}

function showProblem(clip) {
  el.veil.hidden = true;
  el.problemTitle.textContent = clip.picture ? 'This picture could not be opened' : 'This clip could not be opened';
  el.problemText.textContent = clip.error;
  el.problemAdvice.hidden = clip.errorIsAdvice; // the message already says what to do
  el.problemDetail.textContent = clip.errorDetail || '';
  el.problemDetails.hidden = !clip.errorDetail;
  el.problemDetails.open = false;
  el.problem.hidden = false;
}

async function openFromUrl(url, name) {
  el.empty.hidden = true;
  el.veilText.textContent = 'Fetching the clip…';
  el.veil.hidden = false;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`The clip is not there (${res.status}).`);
    const blob = await res.blob();
    addFiles([new File([blob], name, { type: blob.type, lastModified: 0 })]);
  } catch (err) {
    el.veil.hidden = true;
    el.empty.hidden = state.clips.length > 0;
    toast(err?.message || 'The clip could not be fetched.', { error: true });
  }
}

/* ---------- canvases: several videos at once ---------- */

const isCanvas = (clip) => !!clip?.board;
const clipById = (id) => state.clips.find((c) => c.id === id) || null;

/** Makes a canvas. `arrange` gets its board first, to put the opening videos on it. */
function newCanvas(arrange) {
  const board = new Board({
    sourceOf: (id) => clipById(id)?.source || null,
    nameOf: (id) => clipById(id)?.name || 'A clip',
  });
  arrange(board);
  const clip = {
    id: `c${state.clips.length + 1}`,
    file: null,
    board,
    name: `Canvas ${state.clips.filter(isCanvas).length + 1}`,
    source: board,
    // The arrangement is saved together with the labels, so Undo also takes back a move or a resize.
    labels: new LabelStore({ extra: { get: () => board.layout(), set: (saved) => board.setLayout(saved) } }),
    thumbs: new Map(),
    lastFrame: 0,
    unsaved: new Set(),
    error: null,
    trim: null,
  };
  state.clips.push(clip);
  return clip;
}

/** The pictures of a canvas have changed: the previews, the ruler and the frame on screen follow. */
function canvasChanged(clip, frame = null) {
  clip.thumbs.clear();
  clip.unsaved = new Set(clip.labels.frames()); // every labelled picture is a different picture now
  const count = clip.source.frameCount;
  if (clip !== state.current) {
    clip.lastFrame = Math.min(clip.lastFrame, count - 1);
    renderClipList();
    return;
  }
  const at = Math.max(0, Math.min(count - 1, frame ?? player.frame));
  if (ruler.count !== count) ruler.setClip(count);
  ruler.setMarks(clip.labels.frames());
  ruler.setFrame(at);
  if (stage.tileId && !clip.board.tile(stage.tileId)) stage.selectTile(null);
  if (at !== player.frame) player.seek(at);
  player.refresh();
  refreshAll();
  player.settled().then(() => {
    if (state.current !== clip) return;
    for (const f of clip.labels.frames()) updateThumb(clip, f);
    renderFrameList();
  });
}

/**
 * Makes one change to a canvas (`change` gets its board) as a single undo step, then brings
 * the screen up to date. If `change` returns { dx, dy }, the labels that are on no video move
 * that far; the labels on a video always follow their video.
 */
function changeCanvas(clip, change) {
  const board = clip.board;
  const fpsBefore = board.fps;
  const onScreen = clip === state.current ? player.frame : clip.lastFrame;
  const result = change(board);
  const followed = carryLabels(clip.labels, board, result && typeof result.dx === 'number' ? result : null);
  // A faster or slower video joined or left: every label stays at the same moment in time.
  const k = board.fps / fpsBefore;
  const last = board.frameCount - 1;
  clip.labels.remap((f) => Math.min(last, k === 1 ? f : Math.round(f * k)));
  scaleTrim(clip, k);
  // Labels that are on another frame now: a video was trimmed or given another frame, and its
  // labels stay on their pictures; or the canvas got shorter than the frame they were on.
  const went = [];
  if (k === 1 && clip === state.current) {
    const places = clip.labels.savedPlaces();
    for (const [frame, list] of clip.labels.byFrame) {
      for (const a of list) if (places.has(a.id) && places.get(a.id) !== frame) went.push(frame);
    }
  }
  if (!clip.labels.commit()) {
    // Nothing is different after all (a video let go where it was picked up, say).
    if (clip === state.current) {
      player.refresh();
      updateCanvasBar();
      renderVideoSliders();
    }
    return result;
  }
  canvasChanged(clip, Math.min(last, Math.round(onScreen * k)));
  if (went.length) {
    const where = went.every((f) => f === went[0]) ? `frame ${went[0] + 1}` : 'other frames';
    const why = followed < went.length ? '' : went.length === 1 ? ', where its picture is' : ', where their pictures are';
    toast(`${went.length === 1 ? '1 label is' : `${went.length} labels are`} now on ${where}${why}.`);
  }
  return result;
}

/** A video was moved or resized by hand. */
function layoutEdited() {
  const clip = state.current;
  if (!isCanvas(clip)) return;
  hint('');
  changeCanvas(clip, (board) => {
    board.auto = false;
  });
}

function removeFromCanvas(tileId) {
  const clip = state.current;
  if (!isCanvas(clip)) return;
  const tile = clip.board.tile(tileId);
  if (!tile) return;
  const name = clipById(tile.clip)?.name || 'It';
  stage.selectTile(null);
  changeCanvas(clip, (board) => board.remove(tileId));
  toast(`${name} is off the canvas. Ctrl+Z puts it back.`);
}

/**
 * Puts clips on a canvas. If a canvas is open they join it. If a single clip is open, a new
 * canvas is made that holds that clip and the new ones side by side.
 * @param {Array} clips  entries of the Clips list
 * @param {{ at?: {x:number, y:number}|null }} [o]  the spot on an open canvas where they were dropped
 */
async function putOnCanvas(clips, { at = null } = {}) {
  if (el.mp4Dialog.open) return;
  clips = clips.filter((c) => c && !isCanvas(c));
  if (!clips.length) return;
  stage.commitEditor();
  player.pause();

  const open = state.current;
  let canvas = isCanvas(open) ? open : null;
  const starting = !canvas;
  // A canvas started while a clip is on screen takes that clip along.
  const wanted = starting && open?.source && !clips.includes(open) ? [open, ...clips] : clips;

  const token = ++state.loadToken;
  if (wanted.some((c) => !c.source)) {
    cancelConversion();
    el.empty.hidden = true;
    el.veilText.textContent = 'Reading the clip…';
    el.veil.hidden = false;
  }
  const ready = [];
  const failed = [];
  for (const c of wanted) {
    try {
      if (!c.source) {
        c.source = await openClip(c.file, {
          onStatus: (text) => {
            if (token === state.loadToken) el.veilText.textContent = text;
          },
        });
      }
      if (token !== state.loadToken) return;
      c.error = null;
      ready.push(c);
    } catch (err) {
      if (token !== state.loadToken) return;
      console.error(err);
      c.error = err?.message || String(err);
      c.errorDetail = err?.detail || '';
      c.errorIsAdvice = !!err?.isAdvice;
      failed.push(c);
    }
  }
  el.veil.hidden = true;
  if (failed.length) {
    toast(
      `${failed.map((c) => c.name).join(', ')} could not be opened, so ${failed.length === 1 ? 'it was' : 'they were'} not added.`,
      { error: true },
    );
  }
  if (!ready.length) {
    el.empty.hidden = state.clips.length > 0;
    refreshAll();
    return;
  }

  let newest = null;
  const place = (board) => {
    ready.forEach((c, i) => {
      newest = board.add(c.id, at && !starting ? { x: at.x + i * 28, y: at.y + i * 28 } : null);
    });
    if (board.auto) board.tidy(); // still arranged by the app: keep the videos in neat rows
  };
  if (starting) {
    canvas = newCanvas(place);
    await selectClip(canvas);
  } else {
    changeCanvas(canvas, place);
  }
  if (state.current !== canvas) return;

  // Moving and resizing are done with Select, so that is the tool to be holding now.
  setTool('select');
  if (newest) stage.selectTile(newest.id);
  hint(
    starting
      ? `${canvas.name} holds ${canvas.board.holds()}. Drag one to move it, and drag a corner to resize it.` +
          (canvas.board.counts().videos > 1 ? ' Each video has its own slider under the ruler, with handles to trim it.' : '')
      : `${ready.length === 1 ? ready[0].name : countOf(ready)} added. Drag to move, and drag a corner to resize.`,
  );
}

/* ---------- a canvas: one frame slider per video ---------- */

const ICON_BACK =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.2 3.2 5.4 8l4.8 4.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_CROSS =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const ICON_ON =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.8 3.2 10.6 8l-4.8 4.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * Makes one video on the open canvas show `frame` of its own clip on the canvas frame that is
 * on screen. `live` is the dot of its bar still being dragged: the picture follows, and the
 * change becomes one undo step when it is let go.
 */
function setVideoFrame(tileId, frame, { live = false } = {}) {
  const clip = state.current;
  const tile = clip?.board?.tile(tileId);
  if (!tile) return;
  stage.commitEditor();
  player.pause();
  clip.board.setFrameAt(tile, player.frame, frame);
  if (live) {
    carryLabels(clip.labels, clip.board); // the labels on this video stay with their pictures
    player.refresh();
    syncVideoSliders();
  } else {
    changeCanvas(clip, () => {});
  }
}

const videoBars = new Map(); // the id of a video on the open canvas -> its bar (see clipbar.js)

const rowOfVideo = (tileId) => [...el.videoSliders.children].find((row) => row.dataset.tile === tileId) || null;

/**
 * A trim handle of one video on the canvas is being dragged. While it is held, that video
 * shows the frame at the cut; when it is let go, the video keeps only the part between its
 * two handles, as one undo step.
 */
function trimVideo(tileId, which, frame, phase, kept) {
  const clip = state.current;
  const board = clip?.board;
  const tile = board?.tile(tileId);
  if (!tile) return;
  const row = rowOfVideo(tileId);
  if (phase === 'start') {
    stage.commitEditor();
    player.pause();
  }
  if (phase === 'end' || phase === 'cancel') {
    if (row) delete row.dataset.trimming;
    board.clearPreview();
    if (phase === 'end') changeCanvas(clip, (b) => b.setKept(tile, kept.from, kept.to));
    else player.refresh();
    syncVideoSliders();
    if (phase === 'end' && board.keptOf(tile).trimmed && !state.taughtVideoTrim) {
      state.taughtVideoTrim = true;
      hint(
        'This video now plays only the part between its two handles, and starts it again when it runs out. The canvas lasts as long as its longest video.',
      );
    }
    return;
  }
  board.setPreview(tileId, frame);
  player.refresh();
  if (row) {
    row.dataset.trimming = '1';
    const out = row.querySelector('output');
    out.dataset.text = '';
    out.textContent = `${which === 'start' ? 'Starts at' : 'Ends at'} ${frame + 1}`;
  }
}

/** Keeps the whole of one video on the canvas again. */
function untrimVideo(tileId) {
  const clip = state.current;
  const tile = clip?.board?.tile(tileId);
  if (!tile) return;
  stage.commitEditor();
  player.pause();
  changeCanvas(clip, (b) => b.setKept(tile, null, null));
}

/** Builds the slider rows when the videos on the canvas have changed, then fills in the frames. */
function renderVideoSliders() {
  const board = state.current?.board || null;
  // In the order the videos were added, which stays the same when one is brought to the front.
  // A picture has no frames to choose between, so it gets no slider.
  const tiles = board
    ? board.tiles.filter((t) => !clipById(t.clip)?.source?.still).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    : [];
  el.videoSliders.hidden = tiles.length === 0;
  const key = tiles.map((t) => `${t.id}/${t.clip}/${board.framesOf(t)}`).join(' ');
  if (el.videoSliders.dataset.key !== key) {
    el.videoSliders.dataset.key = key;
    for (const bar of videoBars.values()) bar.destroy();
    videoBars.clear();
    el.videoSliders.replaceChildren(
      ...tiles.map((t) => {
        const id = t.id;
        const name = clipById(t.clip)?.name || 'Video';
        const n = board.framesOf(t);
        const row = document.createElement('div');
        row.className = 'vs-row';
        row.dataset.tile = id;

        const pick = document.createElement('button');
        pick.type = 'button';
        pick.className = 'vs-name';
        pick.textContent = name;
        pick.title = `${name}: select it on the canvas`;
        pick.addEventListener('click', () => {
          setTool('select');
          stage.selectTile(id);
        });

        // The video's own clip from end to end: a dot for its frame, and a handle at each end to trim it.
        const bar = new ClipBar({
          label: `Frame of ${name}`,
          onFrame: (frame, phase) => setVideoFrame(id, frame, { live: phase !== 'end' }),
          onTrim: (which, frame, phase, kept) => trimVideo(id, which, frame, phase, kept),
        });
        videoBars.set(id, bar);

        const step = (by, icon, what) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'icon-btn vs-step';
          b.innerHTML = icon;
          b.title = `This video ${what} one frame`;
          b.setAttribute('aria-label', `${name}: ${what} one frame`);
          b.disabled = n < 2;
          b.addEventListener('click', () => {
            const tile = state.current?.board?.tile(id);
            if (tile) setVideoFrame(id, state.current.board.frameFor(tile, player.frame) + by); // goes round at the ends
          });
          return b;
        };

        const whole = document.createElement('button');
        whole.type = 'button';
        whole.className = 'icon-btn vs-whole';
        whole.innerHTML = ICON_CROSS;
        whole.title = 'Keep the whole of this video again';
        whole.setAttribute('aria-label', `${name}: keep the whole video again`);
        whole.addEventListener('click', () => untrimVideo(id));

        row.append(pick, step(-1, ICON_BACK, 'back'), bar.el, step(1, ICON_ON, 'forward'), document.createElement('output'), whole);
        return row;
      }),
    );
  }
  syncVideoSliders();
}

/** Shows, on each video's bar, the frame of that video that is on screen now and the part of it that is kept. */
function syncVideoSliders() {
  const board = state.current?.board || null;
  if (!board || el.videoSliders.hidden) return;
  for (const row of el.videoSliders.children) {
    const tile = board.tile(row.dataset.tile);
    if (!tile) continue;
    if (tile.id === stage.tileId) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
    if (row.dataset.trimming) continue; // a handle is being dragged: the row says where it is
    const n = board.framesOf(tile);
    const kept = board.keptOf(tile);
    const frame = board.frameFor(tile, player.frame);
    videoBars.get(tile.id)?.set({ count: n, from: kept.from, to: kept.to, frame });
    const out = row.querySelector('output');
    const text = `${frame + 1} of ${n}`;
    if (out.dataset.text !== text) {
      out.dataset.text = text;
      out.innerHTML = `<b>${frame + 1}</b> of ${n}`;
    }
    out.title = kept.trimmed ? `Frames ${kept.from + 1} to ${kept.to + 1} of this video are kept` : '';
    row.querySelector('.vs-whole').disabled = !kept.trimmed;
  }
}

function updateCanvasBar() {
  const clip = state.current;
  const board = clip?.board || null;
  el.canvasBar.hidden = !board;
  if (!board) return;

  const shape = board.shape();
  const options = CANVAS_SHAPES.map((s) => [s.id, `${s.name} (${s.width} × ${s.height})`]);
  if (shape === 'custom') options.push(['custom', `Fitted (${board.width} × ${board.height})`]);
  const key = options.map((o) => o.join('=')).join(';');
  if (el.canvasSize.dataset.key !== key) {
    el.canvasSize.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    el.canvasSize.dataset.key = key;
  }
  el.canvasSize.value = shape;

  const some = board.tiles.length > 0;
  el.canvasFit.disabled = !some;
  el.canvasTidy.disabled = !some;

  // The buttons for one video are always there, so the picture does not jump when a video is selected.
  const tile = stage.selectedTile();
  const idle = !some
    ? 'Nothing on the canvas yet'
    : board.counts().pictures
      ? 'Click a video or picture to select it'
      : 'Click a video to select it';
  const name = tile ? clipById(tile.clip)?.name || 'Video' : idle;
  el.tileName.textContent = name;
  el.tileName.title = tile ? name : '';
  el.tileName.classList.toggle('is-none', !tile);
  el.tileFront.disabled = !tile || board.tiles[board.tiles.length - 1] === tile;
  el.tileRemove.disabled = !tile;
}

/* ---------- what the screen shows ---------- */

function refreshAll() {
  renderClipList();
  renderFrameList();
  updateFacts();
  updateCounter();
  updateButtons();
  updateCanvasBar();
  renderVideoSliders();
  showTrim();
}

function updateDelete() {
  el.deleteBtn.disabled = !stage.selected() && !stage.selectedTile();
}

function updateFacts() {
  const src = state.current?.source;
  el.facts.hidden = !src;
  if (!src) return;
  el.factSize.textContent = `${src.width} × ${src.height}`;
  // A single picture has no speed and no length.
  const still = src.frameCount < 2;
  el.factFps.parentElement.hidden = still;
  el.factLength.parentElement.hidden = still;
  el.factFps.textContent = `${trimNumber(src.fps)} frames/s`;
  el.factLength.textContent = `${plural(src.frameCount, 'frame')} (${trimNumber(src.frameCount / src.fps, 1)} s)`;
  el.factKind.textContent = src.kind;
  el.factKind.title = src.note ? `Converted because: ${src.note}` : '';
}

function updateCounter() {
  const src = state.current?.source;
  if (!src) {
    el.counterNow.textContent = '–';
    el.counterOf.textContent = '';
    return;
  }
  el.counterNow.textContent = String(player.frame + 1);
  el.counterOf.textContent = `of ${src.frameCount}`;
}

function updateButtons() {
  const clip = state.current;
  const ready = !!clip?.source;
  const nothing = isCanvas(clip) && clip.board.tiles.length === 0; // an empty canvas has nothing to play or save
  const still = ready && clip.source.frameCount < 2; // a picture, or a canvas of pictures: one frame
  for (const b of [el.prevBtn, el.playBtn, el.nextBtn, el.mp4Btn]) b.disabled = !ready || nothing || still;
  el.downloadBtn.disabled = !ready || nothing;
  const t = trimOf(clip);
  el.mp4Btn.title =
    still && !nothing
      ? `${isCanvas(clip) ? 'A canvas of pictures only' : 'A picture'} has nothing to play, so there is no video to save. Download this frame saves it as a picture.`
      : t.trimmed
        ? `Save the trimmed part, frames ${t.start + 1} to ${t.end + 1}, as an MP4 video`
        : 'Save the whole clip as an MP4 video';
  el.undoBtn.disabled = !clip || !clip.labels.canUndo();
  el.redoBtn.disabled = !clip || !clip.labels.canRedo();
  updateDelete();
  el.playBtn.classList.toggle('is-playing', player.playing);
  el.playBtn.setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
  el.ruler.setAttribute('aria-valuemax', String(clip?.source?.frameCount || 1));
}

const CLIP_MIME = 'application/x-echo-clip'; // what a clip dragged out of the list carries

const ICON_CANVAS =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="3" width="12.4" height="10" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 3v10M1.8 8h12.4" stroke="currentColor" stroke-width="1.2"/></svg>';
const ICON_PICTURE =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="3" width="12.4" height="10" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="5.5" cy="6.5" r="1.1" fill="currentColor"/><path d="M2.6 11.8l3.4-3.2 2.3 1.9 2.2-2.6 2.9 3.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
const ICON_PLUS =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

function renderClipList() {
  el.clipsEmpty.hidden = state.clips.length > 0;
  const open = state.current;
  el.clipList.replaceChildren(
    ...state.clips.map((clip) => {
      const li = document.createElement('li');
      li.className = 'clip-row';
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'clip';
      b.title = clip.name;
      if (clip === open) b.setAttribute('aria-current', 'true');
      if (isCanvas(clip)) b.insertAdjacentHTML('beforeend', ICON_CANVAS);
      else if (clip.picture) b.insertAdjacentHTML('beforeend', ICON_PICTURE);
      const name = document.createElement('span');
      name.className = 'clip-name';
      name.textContent = clip.name;
      b.append(name);
      if (isCanvas(clip)) {
        const holds = document.createElement('span');
        holds.className = 'clip-holds';
        const { videos, pictures } = clip.board.counts();
        holds.textContent =
          videos && pictures ? plural(videos + pictures, 'item') : pictures ? plural(pictures, 'picture') : plural(videos, 'video');
        b.append(holds);
      }
      const n = clip.labels.frames().length;
      if (clip.error) {
        const bad = document.createElement('span');
        bad.className = 'clip-bad';
        bad.textContent = 'not opened';
        b.append(bad);
      } else if (n) {
        const count = document.createElement('span');
        count.className = 'clip-count';
        count.textContent = `${n} labelled`;
        b.append(count);
      }
      b.addEventListener('click', () => selectClip(clip));
      li.append(b);

      if (!isCanvas(clip)) {
        // A clip goes onto a canvas by being dragged to the picture, or with the + beside it.
        const beside = !isCanvas(open) && !!open?.source && open !== clip;
        const what = isCanvas(open)
          ? `Add to ${open.name}`
          : beside
            ? `Put on a canvas, beside the ${open.picture ? 'picture' : 'clip'} that is open`
            : 'Put on a canvas';
        b.draggable = true;
        b.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData(CLIP_MIME, clip.id);
          e.dataTransfer.effectAllowed = 'copy';
          hint(
            isCanvas(state.current)
              ? 'Drop it on the canvas, where you want it.'
              : beside
                ? 'Drop it on the big picture area to put both on one canvas.'
                : 'Drop it on the big picture area to put it on a canvas.',
          );
        });
        b.addEventListener('dragend', () => {
          stage.setDropTarget(false);
        });
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'icon-btn clip-add';
        add.title = what;
        add.setAttribute('aria-label', `${what}: ${clip.name}`);
        add.innerHTML = ICON_PLUS;
        add.addEventListener('click', () => putOnCanvas([clip]));
        li.append(add);
      }
      return li;
    }),
  );
}

function makeThumb(image, items, unit) {
  const canvas = document.createElement('canvas');
  const w = 152;
  const h = Math.max(1, Math.round((w * image.height) / image.width));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, w, h);
  ctx.scale(w / image.width, w / image.width);
  drawAnnotations(ctx, items, unit);
  return canvas;
}

/** Rebuilds the little preview for one labelled frame. */
function updateThumb(clip, frame) {
  const items = clip.labels.get(frame);
  if (!items.length) {
    clip.thumbs.delete(frame);
    return;
  }
  if (clip === state.current && stage.hasFrame && stage.frameIndex === frame) {
    clip.thumbs.set(frame, makeThumb(stage.frameCanvas, items, unitOf(clip.source)));
    return;
  }
  if (!clip.source) return;
  clip.source
    .getFrame(frame)
    .then((bmp) => {
      const latest = clip.labels.get(frame);
      if (!latest.length) return;
      clip.thumbs.set(frame, makeThumb(bmp, latest, unitOf(clip.source)));
      if (clip === state.current) renderFrameList();
    })
    .catch(() => {});
}

function renderFrameList() {
  const clip = state.current;
  const frames = clip ? clip.labels.frames() : [];
  el.framesEmpty.hidden = frames.length > 0;
  el.zipBtn.hidden = frames.length < 2;
  el.zipBtn.textContent = `Download all ${frames.length} as a zip`;

  el.frameList.replaceChildren(
    ...frames.map((f) => {
      const li = document.createElement('li');
      li.className = 'frame-row';
      li.dataset.frame = String(f);
      if (f === player.frame) li.setAttribute('aria-current', 'true');

      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'frame-go';
      go.title = `Go to frame ${f + 1}`;
      let thumb = clip.thumbs.get(f);
      if (!thumb) {
        thumb = document.createElement('canvas');
        thumb.width = 152;
        thumb.height = clip.source ? Math.round((152 * clip.source.height) / clip.source.width) : 114;
      }
      const text = document.createElement('span');
      const title = document.createElement('span');
      title.className = 'frame-title';
      title.textContent = `Frame ${f + 1}`;
      const sub = document.createElement('span');
      sub.className = 'frame-sub';
      const saved = !clip.unsaved.has(f);
      sub.textContent = `${plural(clip.labels.get(f).length, 'label')}, ${saved ? 'downloaded' : 'not downloaded'}`;
      text.append(title, sub);
      go.append(thumb, text);
      go.addEventListener('click', () => {
        player.pause();
        player.seek(f);
      });

      const dl = document.createElement('button');
      dl.type = 'button';
      dl.className = 'icon-btn';
      dl.title = `Download frame ${f + 1}`;
      dl.setAttribute('aria-label', `Download frame ${f + 1}`);
      dl.innerHTML =
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.4v7.8M4.6 7.2L8 10.6l3.4-3.4M3 13.4h10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      dl.addEventListener('click', () => downloadFrame(f));

      li.append(go, dl);
      return li;
    }),
  );
}

function markCurrentRow() {
  for (const li of el.frameList.children) {
    if (Number(li.dataset.frame) === player.frame) li.setAttribute('aria-current', 'true');
    else li.removeAttribute('aria-current');
  }
}

/* ---------- labels ---------- */

function labelsChanged(frame) {
  const clip = state.current;
  if (!clip) return;
  if (clip.labels.get(frame).length) clip.unsaved.add(frame);
  else clip.unsaved.delete(frame);
  updateThumb(clip, frame);
  ruler.setMarks(clip.labels.frames());
  renderFrameList();
  renderClipList();
  updateButtons();
}

function selectionChanged(item) {
  if (item) {
    const text = item.type === 'text';
    state.style = {
      color: item.color,
      size: item.size,
      box: text ? item.box : state.style.box,
      boxColor: text ? item.boxColor || BOX_DEFAULT.color : state.style.boxColor,
      boxAlpha: text ? item.boxAlpha ?? BOX_DEFAULT.alpha : state.style.boxAlpha,
    };
    showStyle();
  }
  updateDelete();
}

function setTool(tool) {
  state.tool = tool;
  for (const b of el.tools.querySelectorAll('[data-tool]')) {
    b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
  }
  stage.toolChanged();
  if (tool !== 'select') {
    stage.select(null);
    stage.selectTile(null);
  }
}

function showStyle() {
  for (const b of el.swatches.children) b.setAttribute('aria-checked', String(b.dataset.color === state.style.color));
  for (const b of el.sizes.children) b.setAttribute('aria-checked', String(b.dataset.size === state.style.size));
  el.boxToggle.checked = state.style.box;
  // The colour and transparency of the fill only mean something while the fill is on.
  const clear = Math.round((1 - state.style.boxAlpha) * 100);
  el.fillColor.value = state.style.boxColor;
  el.fillColor.disabled = !state.style.box;
  el.fillClear.value = String(clear);
  el.fillClear.disabled = !state.style.box;
  el.fillClearValue.textContent = `${clear}%`;
}

/** `live` marks a change still in motion (a slider being dragged, a colour being picked). */
function setStyle(patch, { live = false } = {}) {
  state.style = { ...state.style, ...patch };
  showStyle();
  stage.restyleSelected(patch, { live });
}

async function undoRedo(which) {
  const clip = state.current;
  if (!clip?.source) return;
  stage.cancel();
  const fpsBefore = clip.source.fps;
  const frame = which === 'undo' ? clip.labels.undo() : clip.labels.redo();
  if (frame == null) return;
  stage.select(null);
  if (frame === LabelStore.LAYOUT) {
    // The arrangement of a canvas went back (or forward) a step, with any labels that moved with it.
    // If its speed changed too, stay on the same moment.
    scaleTrim(clip, clip.source.fps / fpsBefore);
    canvasChanged(clip, Math.round((player.frame * clip.source.fps) / fpsBefore));
    return;
  }
  if (frame !== player.frame) {
    player.pause();
    player.seek(frame);
    await player.settled();
  }
  stage.render();
  labelsChanged(frame);
}

/* ---------- downloads ---------- */

async function frameImage(clip, frame) {
  if (clip === state.current && stage.hasFrame && stage.frameIndex === frame) return stage.frameCanvas;
  return clip.source.getFrame(frame);
}

/** The file name for a downloaded frame. A single picture has no frame number to give. */
function pictureFileName(clip, frame) {
  if (clip.source.frameCount < 2) return `${baseName(clip.name)}_labelled.png`;
  return frameFileName(clip.name, frame, clip.source.frameCount);
}

async function downloadFrame(frame) {
  const clip = state.current;
  if (!clip?.source) return;
  stage.commitEditor();
  if (frame == null) {
    player.pause();
    await player.settled();
    frame = player.frame;
  }
  try {
    const canvas = renderLabelled(await frameImage(clip, frame), clip.labels.get(frame), unitOf(clip.source));
    const name = pictureFileName(clip, frame);
    download(await toPng(canvas), name);
    clip.unsaved.delete(frame);
    renderFrameList();
    toast(`Downloaded ${name}`);
  } catch (err) {
    console.error(err);
    toast(`Frame ${frame + 1} could not be downloaded. ${err?.message || ''}`, { error: true });
  }
}

async function downloadAll() {
  const clip = state.current;
  if (!clip?.source) return;
  stage.commitEditor();
  const frames = clip.labels.frames();
  if (!frames.length) return;
  el.zipBtn.disabled = true;
  try {
    const files = [];
    for (const f of frames) {
      const canvas = renderLabelled(await frameImage(clip, f), clip.labels.get(f), unitOf(clip.source));
      files.push({ name: pictureFileName(clip, f), blob: await toPng(canvas) });
    }
    const name = `${baseName(clip.name)}_labelled_frames.zip`;
    download(await makeZip(files), name);
    for (const f of frames) clip.unsaved.delete(f);
    renderFrameList();
    toast(`Downloaded ${name} with ${plural(frames.length, 'image')}`);
  } catch (err) {
    console.error(err);
    toast(`The zip could not be made. ${err?.message || ''}`, { error: true });
  } finally {
    el.zipBtn.disabled = false;
  }
}

/* ---------- saving the clip as an MP4 video ---------- */

function mp4Choices() {
  const includeLabels = el.mp4Labels.checked && !el.mp4Labels.disabled;
  const t = trimOf(state.current);
  return {
    includeLabels,
    holdSeconds: includeLabels ? Number(el.mp4Hold.value) : 0,
    speed: Number(el.mp4Speed.value),
    // A trimmed clip is saved from its first kept frame to its last, and no further.
    range: t.trimmed ? { start: t.start, end: t.end } : null,
  };
}

/** Says what the chosen options will produce, before anything is written. */
function describeMp4() {
  const clip = state.current;
  if (!clip?.source) return;
  const choices = mp4Choices();
  const plan = planMp4({
    frameCount: clip.source.frameCount,
    fps: clip.source.fps,
    labelledFrames: clip.labels.frames(),
    ...choices,
  });
  el.mp4Hold.disabled = !choices.includeLabels;
  el.mp4Summary.textContent =
    `${mp4FileName(clip.name, choices)} will run for ${trimNumber(plan.seconds, 1)} s: ` +
    `${plural(plan.total, 'frame')} at ${trimNumber(plan.fps)} frames/s.`;
}

function setMp4Busy(busy) {
  el.mp4Options.disabled = busy;
  el.mp4Progress.hidden = !busy;
  el.mp4Save.disabled = busy;
  el.mp4Save.textContent = busy ? 'Saving…' : 'Save MP4';
  el.mp4Cancel.textContent = busy ? 'Stop' : 'Cancel';
}

function showMp4Progress({ phase, done, total, engine }) {
  let part = done / total;
  // The converter works in two passes: getting every frame ready, then writing the video.
  if (engine === 'converter') part = phase === 'preparing' ? part * 0.4 : 0.4 + part * 0.6;
  el.mp4Bar.style.width = `${Math.round(part * 100)}%`;
  el.mp4ProgressText.textContent =
    `${phase === 'preparing' ? 'Preparing' : 'Writing'} frame ${done} of ${total}` +
    (engine === 'converter' ? ', using the built-in converter' : '');
}

function openMp4Dialog() {
  const clip = state.current;
  if (!clip?.source || el.mp4Dialog.open) return;
  stage.commitEditor();
  player.pause();
  const t = trimOf(clip);
  const labelled = clip.labels.frames();
  const n = labelled.filter((f) => f >= t.start && f <= t.end).length; // only the kept part is saved
  el.mp4Lead.textContent = t.trimmed
    ? `Saves the trimmed part of the clip, frames ${t.start + 1} to ${t.end + 1} of ${clip.source.frameCount}, as one MP4 video, which plays in PowerPoint, on phones and in browsers.`
    : 'Saves the whole clip as one MP4 video, which plays in PowerPoint, on phones and in browsers.';
  el.mp4Labels.disabled = n === 0;
  el.mp4Labels.checked = n > 0;
  el.mp4LabelsNote.textContent = n
    ? `${plural(n, 'frame')} ${n === 1 ? 'has' : 'have'} labels. A label shows only on its own frame, so a pause there gives time to read it.`
    : labelled.length
      ? 'The labelled frames are outside the trimmed part, so the video will have no labels.'
      : 'No frames are labelled yet, so the video will be the clip as it is.';
  el.mp4Error.hidden = true;
  el.mp4Bar.style.width = '0%';
  el.mp4ProgressText.textContent = '';
  setMp4Busy(false);
  describeMp4();
  el.mp4Dialog.showModal();
}

async function saveClipAsMp4() {
  const clip = state.current;
  if (!clip?.source || state.saving) return;
  const choices = mp4Choices();
  const name = mp4FileName(clip.name, choices);
  const control = new AbortController();
  state.saving = control;
  el.mp4Error.hidden = true;
  el.mp4Bar.style.width = '0%';
  el.mp4ProgressText.textContent = 'Starting…';
  setMp4Busy(true);
  try {
    const result = await saveMp4({
      source: clip.source,
      labels: clip.labels,
      ...choices,
      signal: control.signal,
      onProgress: showMp4Progress,
    });
    download(result.blob, name);
    if (el.mp4Dialog.open) el.mp4Dialog.close();
    toast(`Saved ${name} (${fileSize(result.blob.size)})`);
  } catch (err) {
    if (!wasStopped(err)) {
      console.error(err);
      el.mp4Error.textContent = `The MP4 could not be saved. ${err?.message || ''}`.trim();
      el.mp4Error.hidden = false;
    }
  } finally {
    state.saving = null;
    setMp4Busy(false);
  }
}

el.mp4Btn.addEventListener('click', openMp4Dialog);
el.mp4Save.addEventListener('click', saveClipAsMp4);
el.mp4Cancel.addEventListener('click', () => {
  if (state.saving) state.saving.abort();
  else el.mp4Dialog.close();
});
for (const control of [el.mp4Labels, el.mp4Hold, el.mp4Speed]) control.addEventListener('change', describeMp4);
// Esc while a video is being written stops the writing and leaves the box open.
el.mp4Dialog.addEventListener('cancel', (e) => {
  if (state.saving) {
    e.preventDefault();
    state.saving.abort();
  }
});
el.mp4Dialog.addEventListener('close', () => state.saving?.abort());

/* ---------- trimming: the part of the clip that is kept ---------- */

/**
 * The part of a clip that Play goes through and that Save as MP4 writes: its first and last
 * frame. clip.trim holds only what was set by hand, so an end that was never moved stays at
 * the last frame when a canvas gets longer.
 */
function trimOf(clip) {
  const last = Math.max(0, (clip?.source?.frameCount || 1) - 1);
  const t = clip?.trim;
  const end = Math.max(Math.min(1, last), Math.min(last, t?.end ?? last));
  // A start that a shorter canvas no longer reaches counts as not set.
  const wanted = Math.max(0, t?.start ?? 0);
  const start = wanted < end ? wanted : 0;
  return { start, end, count: end - start + 1, trimmed: start > 0 || end < last };
}

/** Sets the first or the last frame to keep ({ start } or { end }); null puts that end back. */
function setTrim(clip, patch) {
  const next = { start: null, end: null, ...(clip.trim || {}), ...patch };
  const last = clip.source.frameCount - 1;
  if (next.start != null && next.start <= 0) next.start = null;
  if (next.end != null && next.end >= last) next.end = null;
  clip.trim = next.start == null && next.end == null ? null : next;
  showTrim();
  updateButtons();
}

/**
 * A canvas now runs at another speed: the kept part stays at the same moments. What was set
 * by hand is kept even where a shorter canvas does not reach it (trimOf leaves that out), so
 * it is there again when Undo makes the canvas longer.
 */
function scaleTrim(clip, k) {
  const t = clip.trim;
  if (!t || k === 1) return;
  clip.trim = {
    start: t.start == null ? null : Math.round(t.start * k),
    end: t.end == null ? null : Math.round(t.end * k),
  };
}

/** Brings the trim bar, the player and the words beside Trim up to date with the open clip. */
function showTrim() {
  const clip = state.current;
  const src = clip?.source || null;
  const t = trimOf(clip);
  // Three frames are the fewest that can be trimmed, since two are always kept.
  const can = !!src && src.frameCount > 2;
  if (src) {
    ruler.setTrim(t.start, t.end);
    if (t.trimmed) player.setRange(t.start, t.end);
    else player.setRange();
  }
  el.trimStart.disabled = !can;
  el.trimEnd.disabled = !can;
  el.trimClear.disabled = !t.trimmed;
  el.trimNow.textContent = !can
    ? ''
    : t.trimmed
      ? `Frames ${t.start + 1} to ${t.end + 1}`
      : 'Whole clip';
  el.trimNow.title = t.trimmed
    ? `${plural(t.count, 'frame')} of ${src.frameCount} are kept: ${trimNumber(t.count / src.fps, 1)} s of ${trimNumber(src.frameCount / src.fps, 1)} s`
    : '';
  el.trimNow.classList.toggle('is-on', t.trimmed);
}

/** Starts, or ends, the kept part at the frame on screen. */
function trimHere(which) {
  const clip = state.current;
  if (!clip?.source || el.trimStart.disabled || el.mp4Dialog.open) return;
  stage.commitEditor();
  player.pause();
  const frame = player.frame;
  const last = clip.source.frameCount - 1;
  const t = trimOf(clip);
  if (which === 'start') {
    const start = Math.min(frame, last - 1);
    // A start at or past the end: the old end is no longer wanted.
    setTrim(clip, start >= t.end ? { start, end: null } : { start });
  } else {
    const end = Math.max(frame, 1);
    setTrim(clip, end <= t.start ? { start: null, end } : { end });
  }
  teachTrim();
}

function clearTrim() {
  const clip = state.current;
  if (!clip?.source) return;
  setTrim(clip, { start: null, end: null });
  hint('');
}

/** The first time a clip is trimmed, say what that changes. */
function teachTrim() {
  const t = trimOf(state.current);
  if (!t.trimmed || state.taughtTrim) return;
  state.taughtTrim = true;
  hint('Play and Save as MP4 now use only the part between the two handles. The ✕ beside Trim brings back the whole clip.');
}

el.trimStart.addEventListener('click', () => trimHere('start'));
el.trimEnd.addEventListener('click', () => trimHere('end'));
el.trimClear.addEventListener('click', clearTrim);

/* ---------- player events ---------- */

player.addEventListener('frame', (e) => {
  const { index, bitmap, error } = e.detail;
  if (bitmap) {
    stage.showFrame(bitmap, index);
  } else {
    stage.reset();
    toast(`Frame ${index + 1} could not be read. ${error?.message || ''}`, { error: true });
  }
  ruler.setFrame(index);
  updateCounter();
  markCurrentRow();
  updateDelete();
  syncVideoSliders();
  const clip = state.current;
  if (clip && clip.labels.get(index).length && !clip.thumbs.has(index)) {
    updateThumb(clip, index);
    renderFrameList();
  }
});

player.addEventListener('state', () => {
  updateButtons();
  stage.render();
  if (
    !player.playing &&
    state.current?.source &&
    !state.taughtDrawing &&
    state.tool !== 'select' &&
    state.current.labels.count() === 0
  ) {
    state.taughtDrawing = true;
    hint(
      state.tool === 'text'
        ? 'Paused. Click on the picture to type a label.'
        : 'Paused. Drag on the picture to draw an arrow, or choose Text and click to type a label.',
    );
  } else if (player.playing) {
    hint('');
  }
});

/* ---------- controls ---------- */

for (const c of COLORS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch';
  b.style.setProperty('--c', c.value);
  b.dataset.color = c.value;
  b.title = c.name;
  b.setAttribute('role', 'radio');
  b.setAttribute('aria-label', c.name);
  b.addEventListener('click', () => setStyle({ color: c.value }));
  el.swatches.append(b);
}
showStyle();

el.tools.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tool]');
  if (b) setTool(b.dataset.tool);
});
el.sizes.addEventListener('click', (e) => {
  const b = e.target.closest('[data-size]');
  if (b) setStyle({ size: b.dataset.size });
});
el.boxToggle.addEventListener('change', () => setStyle({ box: el.boxToggle.checked }));

const chosenFillColor = () => ({ boxColor: el.fillColor.value.toLowerCase() });
const chosenFillAlpha = () => ({ boxAlpha: (100 - Number(el.fillClear.value)) / 100 });
el.fillColor.addEventListener('input', () => setStyle(chosenFillColor(), { live: true }));
el.fillColor.addEventListener('change', () => {
  setStyle(chosenFillColor());
  el.fillColor.blur(); // hand the keyboard back to the player
});
el.fillClear.addEventListener('input', () => setStyle(chosenFillAlpha(), { live: true }));
el.fillClear.addEventListener('change', () => setStyle(chosenFillAlpha()));
el.fillClear.addEventListener('pointerup', () => setTimeout(() => el.fillClear.blur(), 0));
el.undoBtn.addEventListener('click', () => undoRedo('undo'));
el.redoBtn.addEventListener('click', () => undoRedo('redo'));
el.deleteBtn.addEventListener('click', () => stage.deleteSelected());

el.canvasSize.addEventListener('change', () => {
  const clip = state.current;
  const shape = CANVAS_SHAPES.find((s) => s.id === el.canvasSize.value);
  if (isCanvas(clip) && shape) {
    stage.commitEditor();
    changeCanvas(clip, (board) => board.setSize(shape.width, shape.height));
  }
  el.canvasSize.blur();
});
el.canvasFit.addEventListener('click', () => {
  const clip = state.current;
  if (!isCanvas(clip)) return;
  stage.commitEditor();
  changeCanvas(clip, (board) => {
    // Labels are kept inside too, so none is cut off.
    const around = [];
    clip.labels.each((a) => {
      if (a.type === 'arrow') {
        around.push({ x: Math.min(a.x1, a.x2), y: Math.min(a.y1, a.y2), w: Math.abs(a.x2 - a.x1), h: Math.abs(a.y2 - a.y1) });
      } else {
        const r = textRect(a, board.unit);
        around.push({ x: r.x, y: r.y, w: r.w, h: r.h });
      }
    });
    return board.fit(around);
  });
});
el.canvasTidy.addEventListener('click', () => {
  const clip = state.current;
  if (isCanvas(clip)) changeCanvas(clip, (board) => board.tidy());
});
el.tileFront.addEventListener('click', () => {
  const tile = stage.selectedTile();
  if (tile && isCanvas(state.current)) changeCanvas(state.current, (board) => board.toFront(tile.id));
});
el.tileRemove.addEventListener('click', () => stage.deleteSelected());

el.prevBtn.addEventListener('click', () => player.step(-1));
el.nextBtn.addEventListener('click', () => player.step(1));
el.playBtn.addEventListener('click', () => player.toggle());
el.speed.addEventListener('change', () => {
  player.setSpeed(Number(el.speed.value));
  el.speed.blur();
});
el.loopToggle.addEventListener('change', () => player.setLoop(el.loopToggle.checked));
el.downloadBtn.addEventListener('click', () => downloadFrame());
el.zipBtn.addEventListener('click', () => downloadAll());

el.openBtn.addEventListener('click', () => el.fileInput.click());
el.openBtn2.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', () => {
  if (el.fileInput.files.length) {
    if (isCanvas(state.current)) {
      // A canvas is open: it stays open, and the new clips wait in the list to be put on it.
      const added = addFiles(el.fileInput.files, { open: false });
      if (added.length) {
        hint(
          `${countOf(added, 'clip')} added to the list. Drag ${added.length === 1 ? 'it' : 'them'} onto the canvas, or press + beside ${added.length === 1 ? 'it' : 'each'}.`,
        );
      }
    } else {
      addFiles(el.fileInput.files);
    }
  }
  el.fileInput.value = '';
});
el.sampleBtn.addEventListener('click', () => openFromUrl('samples/sample-echo.avi', 'sample-echo.avi'));
el.retryBtn.addEventListener('click', () => state.current && selectClip(state.current, { force: true }));

// After a mouse click on a control, hand the keyboard back to the player
// so Space and the arrow keys keep working.
document.addEventListener('click', (e) => {
  if (e.detail === 0) return; // keyboard-activated: leave focus where it is
  if (el.mp4Dialog.open) return; // the box keeps its own focus
  setTimeout(() => {
    const a = document.activeElement;
    // (a colour or slider control gives the keyboard back itself, once its change is finished)
    if (a && a !== document.body && a !== el.editor && a.tagName !== 'SELECT' && a.type !== 'color' && a.type !== 'range') {
      a.blur();
    }
  }, 0);
});

/* ---------- keyboard ---------- */

window.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t === el.editor) return;
  const tag = t && t.tagName;
  const mod = e.ctrlKey || e.metaKey;

  if (el.mp4Dialog.open) {
    // The player's shortcuts wait while the Save as MP4 box is open.
    if (mod && ['s', 'o'].includes(e.key.toLowerCase())) e.preventDefault();
    return;
  }

  if (mod && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'z') {
      e.preventDefault();
      undoRedo(e.shiftKey ? 'redo' : 'undo');
    } else if (k === 'y') {
      e.preventDefault();
      undoRedo('redo');
    } else if (k === 's') {
      e.preventDefault();
      downloadFrame();
    } else if (k === 'o') {
      e.preventDefault();
      el.fileInput.click();
    }
    return;
  }
  if (e.altKey) return;
  if (tag === 'SELECT') return;
  if ((tag === 'BUTTON' || tag === 'INPUT') && (e.key === ' ' || e.key === 'Enter')) return;
  // A slider that has the keyboard keeps its own arrow keys.
  if (tag === 'INPUT' && t.type === 'range' && /^(Arrow|Home|End|Page)/.test(e.key)) return;

  const ready = !!state.current?.source;
  switch (e.key) {
    case ' ':
      if (ready) {
        e.preventDefault();
        player.toggle();
      }
      break;
    case 'ArrowLeft':
      if (ready) {
        e.preventDefault();
        player.step(e.shiftKey ? -10 : -1);
      }
      break;
    case 'ArrowRight':
      if (ready) {
        e.preventDefault();
        player.step(e.shiftKey ? 10 : 1);
      }
      break;
    case 'Home':
      if (ready) {
        e.preventDefault();
        player.pause();
        player.seek(0);
      }
      break;
    case 'End':
      if (ready) {
        e.preventDefault();
        player.pause();
        player.seek(player.frameCount - 1);
      }
      break;
    case 'Delete':
    case 'Backspace':
      if (stage.deleteSelected()) e.preventDefault();
      break;
    case 'Escape':
      stage.cancel();
      hint('');
      break;
    case 'v':
    case 'V':
      setTool('select');
      break;
    case 'a':
    case 'A':
      setTool('arrow');
      break;
    case 't':
    case 'T':
      setTool('text');
      e.preventDefault();
      break;
    case 'i':
    case 'I':
      trimHere('start');
      break;
    case 'o':
    case 'O':
      trimHere('end');
      break;
    default:
  }
});

/* ---------- drag and drop ---------- */

const carriesFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!carriesFiles(e) || el.mp4Dialog.open) return;
  e.preventDefault();
  dragDepth++;
  el.dropVeilText.textContent = isCanvas(state.current)
    ? 'Drop clips or pictures to add them to the canvas'
    : 'Drop clips or pictures to open them';
  el.dropVeil.hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (carriesFiles(e)) e.preventDefault();
});
window.addEventListener('dragleave', (e) => {
  if (!carriesFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) el.dropVeil.hidden = true;
});
window.addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  el.dropVeil.hidden = true;
  if (!e.dataTransfer.files.length) return;
  if (isCanvas(state.current)) {
    // A canvas is open: the dropped clips go onto it (where they were dropped, if that was on the picture).
    const onPicture = el.stage.contains(e.target);
    putOnCanvas(addFiles(e.dataTransfer.files, { open: false }), {
      at: onPicture ? stage.pointAt(e.clientX, e.clientY) : null,
    });
  } else {
    addFiles(e.dataTransfer.files);
  }
});

// A clip dragged out of the Clips list and dropped on the picture goes onto a canvas.
const carriesClip = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes(CLIP_MIME);
el.stage.addEventListener('dragover', (e) => {
  if (!carriesClip(e) || el.mp4Dialog.open) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  stage.setDropTarget(true);
});
el.stage.addEventListener('dragleave', (e) => {
  if (carriesClip(e) && !el.stage.contains(e.relatedTarget)) stage.setDropTarget(false);
});
el.stage.addEventListener('drop', (e) => {
  if (!carriesClip(e)) return;
  e.preventDefault();
  stage.setDropTarget(false);
  const clip = clipById(e.dataTransfer.getData(CLIP_MIME));
  if (clip) putOnCanvas([clip], { at: stage.pointAt(e.clientX, e.clientY) });
});

/* ---------- leaving with work not downloaded ---------- */

window.addEventListener('beforeunload', (e) => {
  if (state.clips.some((c) => c.unsaved.size > 0)) {
    e.preventDefault();
    e.returnValue = '';
  }
});

/* ---------- start ---------- */

// Text labels are drawn with the interface typeface; make sure it is ready before drawing.
document.fonts?.load('600 16px "IBM Plex Sans"').then(() => stage.render()).catch(() => {});

if (typeof VideoDecoder === 'undefined') {
  console.info('This browser has no WebCodecs: MP4 clips will go through the converter.');
}

refreshAll();

// A clip can be named in the address for quick checks: ?clip=samples/sample-echo.avi
const asked = new URLSearchParams(location.search).get('clip');
if (asked && /^[\w./-]+$/.test(asked) && !asked.includes('..')) {
  openFromUrl(asked, asked.split('/').pop());
}

// Handle for troubleshooting from the browser console.
window.echoLabeller = { state, player, stage, ruler, addFiles, openClip, putOnCanvas, changeCanvas, trimOf, setTrim };
