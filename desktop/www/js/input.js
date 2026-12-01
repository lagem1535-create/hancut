import { settings } from './settings.js';
import { penState } from './native.js';

// 펜/손가락 입력 분배: S펜은 그리기, 손가락은 확대·이동 (손바닥 무시)
export class InputRouter {
  constructor(ed) {
    this.ed = ed;
    this.el = ed.stage;
    this.ptrs = new Map();
    this.mode = null;      // draw | gesture | pan | wait
    this.drawId = null;
    this.tap = null;
    const el = this.el;
    el.addEventListener('pointerdown', e => this.down(e));
    el.addEventListener('pointermove', e => this.move(e));
    el.addEventListener('pointerup', e => this.up(e, false));
    el.addEventListener('pointercancel', e => this.up(e, true));
    el.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') ed.hideCursor(); });
    el.addEventListener('lostpointercapture', e => { if (this.ptrs.has(e.pointerId)) this.up(e, true); });
    el.addEventListener('wheel', e => {
      e.preventDefault();
      if (e.ctrlKey || !e.shiftKey) ed.view.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0022));
      else ed.view.pan(-e.deltaX, -e.deltaY);
    }, { passive: false });
    el.addEventListener('contextmenu', e => e.preventDefault());
    // 웹 미리보기용: 화면에 닿지 않고 버튼을 두 번 누르면 더블클릭 (앱에서는 네이티브가 처리)
    this._hoverBtn = false; this._hoverT = 0;
    el.addEventListener('pointermove', e => {
      if (e.pointerType !== 'pen' || this.ptrs.size || window.Native) return;
      const b = !!(e.buttons & 2);
      if (b && !this._hoverBtn) { if (e.timeStamp - this._hoverT < 500) { this._hoverT = 0; window.__penDouble && window.__penDouble(); } else this._hoverT = e.timeStamp; }
      this._hoverBtn = b;
    });
  }

  pt(e) {
    const p = this.ed.view.toCanvas(e.clientX, e.clientY);
    p.p = e.pressure; p.type = e.pointerType; p.t = e.timeStamp;
    return p;
  }
  touches() { return [...this.ptrs.values()].filter(p => p.type === 'touch' && !p.palm); }
  fingerDraws() {
    const t = this.ed.tool;
    if (t && t.fingerOk) return true;
    return settings.fingerDraw === 'on' || (settings.fingerDraw === 'auto' && !this.ed.penSeen);
  }

  down(e) {
    if (e.target && e.target.closest && e.target.closest('.ctxbar,.ref-bar,.fit-btn,.edit-banner')) return;
    e.preventDefault();
    const ed = this.ed;
    try { this.el.setPointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
    ed.view.measure();
    const rec = { id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: e.timeStamp };
    this.ptrs.set(e.pointerId, rec);

    if (e.pointerType === 'pen') {
      if (!ed.penSeen) { ed.penSeen = true; }
      if (this.mode === 'draw') {
        const cur = this.ptrs.get(this.drawId);
        if (cur && cur.type !== 'pen') { ed.tool.cancel(); this.mode = null; }
        else return;
      }
      if (this.mode === 'gesture' || this.mode === 'pan') { ed.view.endGesture(); this._endToolGesture(); }
      // S펜 버튼 / 지우개 끝
      const ns = penState();
      const eraserTip = e.button === 5 || (e.buttons & 32) || (ns & 2);
      const side = ((e.buttons & (2 | 4)) || (ns & 1) || e.button === 2) && !eraserTip;
      if (eraserTip) ed.beginTempTool('eraser');
      else if (side && settings.penButton !== 'none') ed.beginTempTool(settings.penButton === 'eyedrop' ? 'eyedrop' : 'eraser');
      this.startDraw(e);
      return;
    }
    if (e.pointerType === 'mouse') {
      if (e.button === 1 || e.button === 2) { this.mode = 'pan'; return; }
      this.startDraw(e);
      return;
    }
    // 손가락
    if (this.ed.penSeen && e.timeStamp - (this.lastPen || -1e9) < 350) { rec.palm = true; return; } // 펜 근처 손바닥
    if (this.mode === 'draw') {
      const cur0 = this.ptrs.get(this.drawId);
      if (cur0 && cur0.type === 'pen') { rec.palm = true; return; } // 펜으로 그리는 중 손바닥 무시
    }
    const ts = this.touches();
    if (this.mode === 'draw') {
      const cur = this.ptrs.get(this.drawId);
      // 두 번째 손가락: 짧은 획이면 취소하고 제스처로
      const elapsed = e.timeStamp - (cur ? cur.t : 0);
      const moved = cur ? Math.hypot(cur.x - cur.sx, cur.y - cur.sy) : 0;
      if (elapsed < 350 || moved < 30) ed.tool.cancel();
      else ed.tool.up(null);
      this.mode = null; this.drawId = null;
    }
    if (ts.length === 1) {
      this.tap = { n: 1, t: e.timeStamp, moved: false };
      if (this.fingerDraws()) this.startDraw(e);
      else this.mode = 'pan';
    } else if (ts.length >= 2) {
      if (this.tap) this.tap.n = Math.max(this.tap.n, ts.length);
      if (ts.length === 2) this.startGesture(ts[0], ts[1]);
    }
  }

  startDraw(e) {
    const ed = this.ed;
    if (!ed.tool) return;
    const ok = ed.tool.down(this.pt(e));
    if (ok) { this.mode = 'draw'; this.drawId = e.pointerId; ed.hideCursor(); }
    else { this.mode = 'wait'; }
  }
  startGesture(a, b) {
    const t = this.ed.tool;
    if (t && t.ownsGesture) { this.toolGesture = true; t.gestureBegin(a, b); }
    else { this.toolGesture = false; this.ed.view.beginGesture(a, b); }
    this.mode = 'gesture';
  }
  _endToolGesture() {
    const t = this.ed.tool;
    if (this.toolGesture && t && t.gestureEnd) t.gestureEnd();
    this.toolGesture = false;
  }

  move(e) {
    const ed = this.ed;
    if (e.pointerType === 'pen') this.lastPen = e.timeStamp;
    const rec = this.ptrs.get(e.pointerId);
    if (!rec) {
      if (e.pointerType === 'pen' || e.pointerType === 'mouse') { ed.view.measure(); ed.showCursor(e.clientX, e.clientY); }
      return;
    }
    if (rec.palm) return;
    const dx = e.clientX - rec.x, dy = e.clientY - rec.y;
    rec.x = e.clientX; rec.y = e.clientY;
    if (this.tap && Math.hypot(rec.x - rec.sx, rec.y - rec.sy) > 12) this.tap.moved = true;

    if (this.mode === 'draw' && e.pointerId === this.drawId) {
      const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      const pts = (list.length ? list : [e]).map(x => this.pt(x));
      let pred = [];
      if (e.pointerType === 'pen' && e.getPredictedEvents) pred = e.getPredictedEvents().map(x => this.pt(x));
      ed.tool.move(pts, pred);
      return;
    }
    if (this.mode === 'gesture') {
      const ts = this.touches();
      if (ts.length >= 2) {
        const t = ed.tool;
        if (this.toolGesture) t.gestureUpdate(ts[0], ts[1]);
        else ed.view.updateGesture(ts[0], ts[1]);
      }
      return;
    }
    if (this.mode === 'pan') ed.view.pan(dx, dy);
  }

  up(e, cancelled) {
    const ed = this.ed;
    const rec = this.ptrs.get(e.pointerId);
    if (!rec) return;
    this.ptrs.delete(e.pointerId);
    if (e.pointerType === 'pen') this.lastPen = e.timeStamp;
    if (rec.palm) { if (!this.ptrs.size) { this.mode = null; this.drawId = null; } return; }
    if (this.mode === 'draw' && e.pointerId === this.drawId) {
      if (cancelled) ed.tool.cancel();
      else ed.tool.up(this.pt(e));
      this.mode = null; this.drawId = null;
      ed.endTempTool(true);
    } else if (this.mode === 'gesture') {
      const ts = this.touches();
      if (ts.length < 2) {
        if (this.toolGesture) this._endToolGesture(); else ed.view.endGesture();
        this.mode = ts.length ? 'wait' : null;
      } else if (ts.length >= 2) {
        // 남은 두 손가락으로 다시 시작
        this.startGesture(ts[0], ts[1]);
      }
    } else if (this.mode === 'pan' || this.mode === 'wait') {
      if (!this.ptrs.size) this.mode = null;
    }
    if (!this.touches().length && this.tap) {
      const t = this.tap; this.tap = null;
      const dur = e.timeStamp - t.t;
      if (!t.moved && dur < 320 && settings.twoFingerUndo) {
        if (t.n === 2) ed.undo(true);
        else if (t.n === 3) ed.redo(true);
      }
    }
    if (!this.ptrs.size) { this.mode = null; this.drawId = null; }
  }

  cancelAll() {
    if (this.mode === 'draw' && this.ed.tool) this.ed.tool.cancel();
    this.ptrs.clear(); this.mode = null; this.drawId = null; this.tap = null;
  }
}
