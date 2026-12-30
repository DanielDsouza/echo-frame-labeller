// The picture area: shows the current frame with its labels, and turns clicks and drags
// into arrows and text. On a canvas of several videos, the Select tool also moves a video
// (drag it) and resizes it (drag a corner).

import {
  drawAnnotations,
  drawSelection,
  hitTest,
  hitArrowEnd,
  unitFor,
  textRect,
  fontFor,
  newId,
  boxFill,
  FONT_STACK,
} from './annotations.js';

const MIN_ARROW_PX = 8; // shorter than this on screen counts as a click, not a drag
const MIN_MOVE_PX = 3; // a video starts to move once the pointer has travelled this far
const CORNER_REACH_PX = 10; // how close to a corner counts as taking hold of it
const SNAP_PX = 8; // a moving video clicks into line within this distance
const CANVAS_ROOM_PX = 14; // space left around a canvas of videos

export class Stage {
  /**
   * @param {object} o
   * @param {HTMLElement} o.host        element the canvas fills
   * @param {HTMLCanvasElement} o.canvas
   * @param {HTMLInputElement} o.editor  text box used while typing a label
   * @param {object} o.app               callbacks and live settings, see main.js
   */
  constructor({ host, canvas, editor, app }) {
    this.host = host;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.editor = editor;
    this.app = app;

    this.frameCanvas = document.createElement('canvas'); // the current frame at full size
    this.hasFrame = false;
    this.frameIndex = -1;
    this.view = { s: 1, ox: 0, oy: 0 };

    this.selectedId = null;
    this.draft = null; // arrow being drawn
    this.drag = null; // label being moved or arrow end being pulled
    this.editing = null; // { id, frame, item }
    this.pendingText = null; // text-tool click waiting for the button to come up

    // Only on a canvas of several videos:
    this.tileId = null; // the selected video
    this.tileDrag = null; // video being moved or resized
    this.guides = null; // lines the video being dragged has clicked to

    canvas.addEventListener('pointerdown', (e) => this._down(e));
    canvas.addEventListener('pointermove', (e) => this._move(e));
    canvas.addEventListener('pointerup', (e) => this._up(e));
    canvas.addEventListener('pointercancel', () => this._cancelPointer());
    canvas.addEventListener('dblclick', (e) => this._dblclick(e));
    canvas.addEventListener('contextmenu', (e) => {
      if (this.draft) e.preventDefault();
    });

    editor.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.commitEditor();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.cancelEditor();
      }
      e.stopPropagation();
    });
    editor.addEventListener('input', () => this._sizeEditor());
    editor.addEventListener('blur', () => this.commitEditor());

    new ResizeObserver(() => {
      if (this.editing) this.commitEditor();
      this.render();
    }).observe(host);
  }

  /* ---------- frame ---------- */

  showFrame(bitmap, index) {
    if (index !== this.frameIndex) this._leaveFrame();
    const fc = this.frameCanvas;
    if (fc.width !== bitmap.width || fc.height !== bitmap.height) {
      fc.width = bitmap.width;
      fc.height = bitmap.height;
    }
    const c = fc.getContext('2d');
    c.drawImage(bitmap, 0, 0);
    this.hasFrame = true;
    this.frameIndex = index;
    this.render();
  }

  reset() {
    this._leaveFrame();
    this.tileDrag = null;
    this.guides = null;
    if (this.tileId) {
      this.tileId = null;
      this.app.onTile?.(null);
    }
    this.hasFrame = false;
    this.frameIndex = -1;
    this.render();
  }

  _leaveFrame() {
    if (this.editing) this.commitEditor();
    this.draft = null;
    this.drag = null;
    this.pendingText = null;
    this.selectedId = null;
    this.app.onSelection?.(null);
  }

  get labels() {
    return this.app.labels();
  }

  items() {
    const store = this.labels;
    return store && this.frameIndex >= 0 ? store.get(this.frameIndex) : [];
  }

  selected() {
    return this.selectedId ? this.items().find((a) => a.id === this.selectedId) || null : null;
  }

  select(id) {
    if (id && this.tileId) {
      this.tileId = null;
      this.app.onTile?.(null);
    }
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.app.onSelection?.(this.selected());
    this.render();
  }

  /* ---------- videos on a canvas ---------- */

  /** The canvas of several videos on screen, or null when a single clip is. */
  get board() {
    return this.app.board?.() || null;
  }

  selectedTile() {
    const board = this.board;
    return board && this.tileId ? board.tile(this.tileId) : null;
  }

  selectTile(id) {
    if (id && this.selectedId) {
      this.selectedId = null;
      this.app.onSelection?.(null);
    }
    if (this.tileId === id) return;
    this.tileId = id;
    this.app.onTile?.(this.selectedTile());
    this.render();
  }

  /** Where a point of the window falls on the picture, in clip (or canvas) pixels. */
  pointAt(clientX, clientY) {
    return this._point({ clientX, clientY });
  }

  /** Shows that a clip being dragged can be dropped here. */
  setDropTarget(on) {
    this.host.classList.toggle('is-drop', !!on);
  }

  _drawCanvasExtras(ctx, board, iw, ih, px) {
    ctx.save();
    // The edge of the canvas, so its shape shows against what surrounds it.
    ctx.lineWidth = px;
    ctx.strokeStyle = 'rgba(115, 136, 160, 0.8)';
    ctx.strokeRect(-px / 2, -px / 2, iw + px, ih + px);

    if (!board.tiles.length) {
      ctx.fillStyle = '#7388a0';
      ctx.font = `500 ${15 * px}px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Drag clips or pictures here from the list, or press + beside one', iw / 2, ih / 2, iw * 0.9);
    }

    if (this.guides) {
      ctx.strokeStyle = '#f4b942';
      ctx.lineWidth = px;
      ctx.setLineDash([6 * px, 4 * px]);
      ctx.beginPath();
      if (this.guides.x != null) {
        ctx.moveTo(this.guides.x, 0);
        ctx.lineTo(this.guides.x, ih);
      }
      if (this.guides.y != null) {
        ctx.moveTo(0, this.guides.y);
        ctx.lineTo(iw, this.guides.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const tile = this.selectedTile();
    if (tile && !this.app.playing()) {
      ctx.lineWidth = 3.5 * px;
      ctx.strokeStyle = 'rgba(16, 22, 29, 0.85)';
      ctx.strokeRect(tile.x, tile.y, tile.w, tile.h);
      ctx.lineWidth = 1.5 * px;
      ctx.strokeStyle = '#f4b942';
      ctx.strokeRect(tile.x, tile.y, tile.w, tile.h);
      const r = 5 * px;
      for (const [x, y] of [
        [tile.x, tile.y],
        [tile.x + tile.w, tile.y],
        [tile.x + tile.w, tile.y + tile.h],
        [tile.x, tile.y + tile.h],
      ]) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
        ctx.lineWidth = 1.5 * px;
        ctx.strokeStyle = '#10161d';
        ctx.strokeRect(x - r, y - r, r * 2, r * 2);
      }
    }
    ctx.restore();
  }

  /* ---------- drawing ---------- */

  render() {
    const { canvas, ctx, host } = this;
    const dpr = window.devicePixelRatio || 1;
    const cw = host.clientWidth;
    const ch = host.clientHeight;
    const pw = Math.max(1, Math.round(cw * dpr));
    const ph = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const board = this.board;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = board ? '#0b1219' : '#000'; // a canvas is black itself, so what surrounds it is a shade lighter
    ctx.fillRect(0, 0, pw, ph);
    if (!this.hasFrame || cw === 0 || ch === 0) return;

    const iw = this.frameCanvas.width;
    const ih = this.frameCanvas.height;
    // A canvas of videos gets a little room around it, so its edge and the corner handles of a
    // video that touches the edge can be seen and taken hold of.
    const room = board ? Math.min(CANVAS_ROOM_PX, cw / 8, ch / 8) : 0;
    const s = Math.min((cw - room * 2) / iw, (ch - room * 2) / ih);
    const ox = Math.round(((cw - iw * s) / 2) * dpr) / dpr;
    const oy = Math.round(((ch - ih * s) / 2) * dpr) / dpr;
    this.view = { s, ox, oy };

    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.frameCanvas, 0, 0);

    const unit = this._unit();
    drawAnnotations(ctx, this.items(), unit, { skipId: this.editing?.id });
    if (this.draft) drawAnnotations(ctx, [this.draft], unit);
    if (board) this._drawCanvasExtras(ctx, board, iw, ih, 1 / s);
    const sel = this.selected();
    if (sel && !this.editing && !this.app.playing()) drawSelection(ctx, sel, unit, 1 / s);
  }

  _unit() {
    return this.app.unit?.() || unitFor(this.frameCanvas.width, this.frameCanvas.height);
  }

  /** Pointer position in clip pixels. */
  _point(e) {
    const rect = this.canvas.getBoundingClientRect();
    const { s, ox, oy } = this.view;
    return { x: (e.clientX - rect.left - ox) / s, y: (e.clientY - rect.top - oy) / s };
  }

  _clamp(p) {
    return {
      x: Math.max(0, Math.min(this.frameCanvas.width, p.x)),
      y: Math.max(0, Math.min(this.frameCanvas.height, p.y)),
    };
  }

  _inside(p) {
    return p.x >= 0 && p.y >= 0 && p.x <= this.frameCanvas.width && p.y <= this.frameCanvas.height;
  }

  /* ---------- pointer ---------- */

  _down(e) {
    if (e.button !== 0 || !this.hasFrame || !this.labels) return;
    if (this.app.playing()) {
      this.app.pause();
      return;
    }
    if (this.editing) {
      // Clicking away finishes the text; it doesn't start anything new.
      this.commitEditor();
      e.preventDefault();
      return;
    }
    // The picture is about to change (a step is still loading): a label started now
    // would land on the wrong frame, so the click waits for the next one.
    if (this.app.moving?.()) return;

    const p = this._point(e);
    const { s } = this.view;
    const unit = this._unit();

    // Second click of a two-click arrow.
    if (this.draft && this.draft.mode === 'click') {
      const c = this._clamp(p);
      this.draft.x2 = c.x;
      this.draft.y2 = c.y;
      this._finishArrow();
      return;
    }

    // Pull an end of the selected arrow.
    const sel = this.selected();
    if (sel && sel.type === 'arrow') {
      const end = hitArrowEnd(sel, p.x, p.y, 9 / s);
      if (end) {
        this.drag = { kind: 'end', end, id: sel.id, moved: false };
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }
    }

    const tool = this.app.tool();
    const board = tool === 'select' ? this.board : null;

    // Take hold of a corner of the selected video.
    const chosen = board ? this.selectedTile() : null;
    const corner = chosen ? board.cornerAt(chosen, p.x, p.y, CORNER_REACH_PX / s) : null;
    if (corner) {
      this.tileDrag = { kind: 'resize', id: chosen.id, corner, downX: e.clientX, downY: e.clientY, moved: false };
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }

    const hit = hitTest(this.items(), p.x, p.y, unit, 5 / s);

    if (tool === 'select') {
      this.select(hit ? hit.id : null);
      if (hit) {
        this.drag = { kind: 'move', id: hit.id, last: p, moved: false };
        this.canvas.setPointerCapture(e.pointerId);
      } else if (board) {
        // No label here: the click is for the video underneath, if there is one.
        const tile = board.tileAt(p.x, p.y);
        this.selectTile(tile ? tile.id : null);
        if (tile) {
          this.tileDrag = {
            kind: 'move',
            id: tile.id,
            grabX: p.x - tile.x,
            grabY: p.y - tile.y,
            downX: e.clientX,
            downY: e.clientY,
            moved: false,
          };
          this.canvas.setPointerCapture(e.pointerId);
        }
      }
      return;
    }

    if (!this._inside(p)) {
      this.select(null);
      return;
    }

    if (tool === 'arrow') {
      const style = this.app.style();
      this.select(null);
      this.draft = {
        id: newId(),
        type: 'arrow',
        x1: p.x,
        y1: p.y,
        x2: p.x,
        y2: p.y,
        color: style.color,
        size: style.size,
        mode: 'drag',
        downX: e.clientX,
        downY: e.clientY,
      };
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === 'text') {
      // Open the text box when the button comes up, so the click doesn't steal its focus.
      this.pendingText = hit && hit.type === 'text' ? { item: hit } : { at: p };
    }
  }

  _move(e) {
    if (!this.hasFrame) return;
    const p = this._point(e);

    if (this.draft) {
      const c = this._clamp(p);
      this.draft.x2 = c.x;
      this.draft.y2 = c.y;
      this.render();
      return;
    }

    if (this.tileDrag) {
      const d = this.tileDrag;
      const board = this.board;
      const tile = board?.tile(d.id);
      if (!tile) {
        this.tileDrag = null;
        this.guides = null;
        return;
      }
      if (!d.moved && Math.hypot(e.clientX - d.downX, e.clientY - d.downY) < MIN_MOVE_PX) return;
      const reach = e.altKey ? 0 : SNAP_PX / this.view.s; // holding Alt places it freely
      this.guides =
        d.kind === 'move'
          ? board.moveTo(tile, p.x - d.grabX, p.y - d.grabY, reach)
          : board.resize(tile, d.corner, p.x, p.y, reach);
      d.moved = true;
      this.app.onTileMoving?.(); // the picture follows
      this.render(); // the outline follows at once
      return;
    }

    if (this.drag) {
      const item = this.labels.find(this.frameIndex, this.drag.id);
      if (!item) {
        this.drag = null;
        return;
      }
      if (this.drag.kind === 'end') {
        const c = this._clamp(p);
        if (this.drag.end === 'head') {
          item.x2 = c.x;
          item.y2 = c.y;
        } else {
          item.x1 = c.x;
          item.y1 = c.y;
        }
      } else {
        let dx = p.x - this.drag.last.x;
        let dy = p.y - this.drag.last.y;
        const w = this.frameCanvas.width;
        const h = this.frameCanvas.height;
        if (item.type === 'arrow') {
          // Keep both ends on the picture.
          dx = Math.max(-Math.min(item.x1, item.x2), Math.min(w - Math.max(item.x1, item.x2), dx));
          dy = Math.max(-Math.min(item.y1, item.y2), Math.min(h - Math.max(item.y1, item.y2), dy));
          item.x1 += dx;
          item.x2 += dx;
          item.y1 += dy;
          item.y2 += dy;
        } else {
          dx = Math.max(-item.x, Math.min(w - item.x, dx));
          dy = Math.max(-item.y, Math.min(h - item.y, dy));
          item.x += dx;
          item.y += dy;
        }
        this.drag.last = { x: this.drag.last.x + dx, y: this.drag.last.y + dy };
      }
      this.drag.moved = true;
      this.render();
      return;
    }

    this._updateCursor(p);
  }

  _up(e) {
    if (this.canvas.hasPointerCapture?.(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);

    if (this.draft && this.draft.mode === 'drag') {
      const travelled = Math.hypot(e.clientX - this.draft.downX, e.clientY - this.draft.downY);
      if (travelled >= MIN_ARROW_PX) {
        this._finishArrow();
      } else {
        // A plain click: the arrow now follows the pointer until the next click.
        this.draft.mode = 'click';
        this.app.hint('Now click the spot the arrow should point at. Esc cancels.');
      }
      return;
    }

    if (this.tileDrag) {
      const moved = this.tileDrag.moved;
      this.tileDrag = null;
      this.guides = null;
      if (moved) this.app.onLayout?.();
      this.render();
      return;
    }

    if (this.drag) {
      const moved = this.drag.moved;
      this.drag = null;
      if (moved && this.labels.commit()) this.app.onChange(this.frameIndex);
      return;
    }

    if (this.pendingText) {
      const pending = this.pendingText;
      this.pendingText = null;
      if (pending.item) this.openEditor(pending.item);
      else this.openEditor(null, pending.at);
    }
  }

  /** Puts a video that was being dragged back where it was. */
  _dropTileDrag() {
    const moved = this.tileDrag?.moved;
    this.tileDrag = null;
    this.guides = null;
    if (moved) this.app.revertLayout?.();
  }

  _cancelPointer() {
    if (this.tileDrag) this._dropTileDrag();
    if (this.drag) {
      this.labels?.revert();
      this.drag = null;
    }
    if (this.draft && this.draft.mode === 'drag') this.draft = null;
    this.pendingText = null;
    this.render();
  }

  _dblclick(e) {
    if (!this.hasFrame || !this.labels || this.app.playing() || this.editing) return;
    const p = this._point(e);
    const hit = hitTest(this.items(), p.x, p.y, this._unit(), 5 / this.view.s);
    if (hit && hit.type === 'text') this.openEditor(hit);
  }

  _finishArrow() {
    const d = this.draft;
    this.draft = null;
    const lengthOnScreen = Math.hypot(d.x2 - d.x1, d.y2 - d.y1) * this.view.s;
    if (lengthOnScreen < MIN_ARROW_PX) {
      this.render();
      return;
    }
    const item = { id: d.id, type: 'arrow', x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2, color: d.color, size: d.size };
    this.labels.add(this.frameIndex, item);
    this.labels.commit();
    this.selectedId = item.id;
    this.app.onSelection?.(item);
    this.app.onChange(this.frameIndex);
    this.app.hint('');
    this.render();
  }

  _updateCursor(p) {
    let cursor = 'default';
    if (!this.hasFrame || this.app.playing()) cursor = 'default';
    else {
      const sel = this.selected();
      const s = this.view.s;
      const tool = this.app.tool();
      if (sel && sel.type === 'arrow' && hitArrowEnd(sel, p.x, p.y, 9 / s)) cursor = 'grab';
      else if (tool === 'arrow') cursor = this._inside(p) ? 'crosshair' : 'default';
      else if (tool === 'text') cursor = this._inside(p) ? 'text' : 'default';
      else {
        const board = this.board;
        const chosen = board ? this.selectedTile() : null;
        const corner = chosen ? board.cornerAt(chosen, p.x, p.y, CORNER_REACH_PX / s) : null;
        if (corner) cursor = corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize';
        else if (hitTest(this.items(), p.x, p.y, this._unit(), 5 / s)) cursor = 'move';
        else if (board && board.tileAt(p.x, p.y)) cursor = 'move';
      }
    }
    if (this.canvas.style.cursor !== cursor) this.canvas.style.cursor = cursor;
  }

  /* ---------- text box ---------- */

  openEditor(item, at) {
    if (!this.hasFrame || !this.labels) return;
    const style = this.app.style();
    const base = item
      ? { ...item }
      : {
          id: null,
          type: 'text',
          x: at.x,
          y: at.y,
          text: '',
          color: style.color,
          size: style.size,
          box: style.box,
          boxColor: style.boxColor,
          boxAlpha: style.boxAlpha,
        };
    this.editing = { id: item ? item.id : null, frame: this.frameIndex, item: base };
    this.selectedId = null;

    const input = this.editor;
    input.value = base.text;
    input.hidden = false;
    input.style.color = base.color;
    input.style.caretColor = base.color;
    // The typing box shows the label's own background fill, so it looks as it will when finished.
    const fill = base.box ? boxFill(base) : null;
    const filled = !!fill && fill.alpha > 0.01;
    input.style.background = filled ? fill.css : '';
    input.classList.toggle('plain', !filled);
    this._sizeEditor();
    this.render();
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }

  _sizeEditor() {
    const ed = this.editing;
    if (!ed) return;
    const input = this.editor;
    const unit = this._unit();
    const { s, ox, oy } = this.view;
    const r = textRect({ ...ed.item, text: input.value || ' ' }, unit);
    const minWidth = r.size * 5;
    const width = Math.max(minWidth, r.w + r.size * 0.9);
    // Keep the box on the stage even if the label starts near the right edge.
    const left = ox + r.x * s;
    const top = oy + r.y * s;
    input.style.left = `${Math.max(0, Math.min(left, this.host.clientWidth - 40))}px`;
    input.style.top = `${top}px`;
    input.style.width = `${width * s}px`;
    input.style.height = `${r.h * s}px`;
    input.style.font = fontFor(ed.item, unit * s);
    input.style.padding = `0 ${r.padX * s}px`;
  }

  commitEditor() {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    const input = this.editor;
    const text = input.value.trim();
    input.hidden = true;
    const store = this.labels;
    if (!store) return;

    let selectId = null;
    if (ed.id) {
      const existing = store.find(ed.frame, ed.id);
      if (existing) {
        if (text) {
          existing.text = text;
          selectId = existing.id;
        } else {
          store.remove(ed.frame, ed.id);
        }
      }
    } else if (text) {
      const item = { ...ed.item, id: newId(), text };
      store.add(ed.frame, item);
      selectId = item.id;
    }
    if (store.commit()) this.app.onChange(ed.frame);
    if (ed.frame === this.frameIndex) {
      this.selectedId = selectId;
      this.app.onSelection?.(this.selected());
    }
    this.render();
  }

  cancelEditor() {
    if (!this.editing) return;
    this.editing = null;
    this.editor.hidden = true;
    this.render();
  }

  /* ---------- actions from the toolbar and keyboard ---------- */

  /** Esc: back out of whatever is in progress. Returns true if something was cancelled. */
  cancel() {
    if (this.editing) {
      this.cancelEditor();
      return true;
    }
    if (this.draft) {
      this.draft = null;
      this.app.hint('');
      this.render();
      return true;
    }
    if (this.tileDrag) {
      this._dropTileDrag();
      this.render();
      return true;
    }
    if (this.drag) {
      this.labels?.revert();
      this.drag = null;
      this.render();
      return true;
    }
    if (this.selectedId) {
      this.select(null);
      return true;
    }
    if (this.tileId) {
      this.selectTile(null);
      return true;
    }
    return false;
  }

  /** Deletes the selected label, or takes the selected video off the canvas. */
  deleteSelected() {
    const tile = this.selectedTile();
    if (tile) {
      this.app.removeTile?.(tile.id);
      return true;
    }
    const sel = this.selected();
    if (!sel || !this.labels) return false;
    this.labels.remove(this.frameIndex, sel.id);
    this.selectedId = null;
    this.app.onSelection?.(null);
    if (this.labels.commit()) this.app.onChange(this.frameIndex);
    this.render();
    return true;
  }

  /**
   * Apply a colour / size / background change to the selected label.
   * `live` is for changes still in motion (a slider being dragged): the label follows on
   * screen, and the change becomes one undo step when the final call comes without it.
   */
  restyleSelected(patch, { live = false } = {}) {
    const sel = this.selected();
    if (!sel || !this.labels) return false;
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (k.startsWith('box') && sel.type !== 'text') continue;
      if (sel[k] !== v) {
        sel[k] = v;
        changed = true;
      }
    }
    if (!live && this.labels.commit()) this.app.onChange(this.frameIndex);
    this.render();
    return changed;
  }

  /** Called when the tool changes, so half-finished work doesn't linger. */
  toolChanged() {
    if (this.editing) this.commitEditor();
    if (this.draft) {
      this.draft = null;
      this.app.hint('');
    }
    this.render();
  }
}
