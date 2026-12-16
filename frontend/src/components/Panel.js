import React, { useEffect, useRef, useState } from 'react';
import { IconButton } from './Icon';

/**
 * A panel that can live in three places:
 *   docked   — inline in the layout (default)
 *   floating — popped out as a draggable, resizable window over the workspace
 *   max      — fills the whole workspace (focus mode)
 * The header always carries pop-out / pop-in, maximise and close controls.
 */
export default function Panel({ title, subtitle, mode = 'docked', onModeChange, onClose, actions, children, className = '' }) {
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState({ w: 560, h: 640 });
  const drag = useRef(null);

  useEffect(() => {
    if (mode !== 'floating') return;
    const w = Math.min(620, window.innerWidth - 80);
    const h = Math.min(720, window.innerHeight - 120);
    setSize({ w, h });
    setPos({ x: Math.max(24, window.innerWidth - w - 48), y: 72 });
  }, [mode]);

  useEffect(() => {
    if (mode !== 'max') return undefined;
    const onKey = e => { if (e.key === 'Escape') onModeChange?.('docked'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, onModeChange]);

  function startMove(e) {
    if (mode !== 'floating' || e.target.closest('button,a,input,select')) return;
    drag.current = { kind: 'move', sx: e.clientX, sy: e.clientY, ...pos };
    attach();
  }
  function startResize(e) {
    e.stopPropagation();
    drag.current = { kind: 'resize', sx: e.clientX, sy: e.clientY, ...size };
    attach();
  }
  function attach() {
    const move = ev => {
      const d = drag.current; if (!d) return;
      if (d.kind === 'move') setPos({ x: Math.max(0, d.x + ev.clientX - d.sx), y: Math.max(0, d.y + ev.clientY - d.sy) });
      else setSize({ w: Math.max(340, d.w + ev.clientX - d.sx), h: Math.max(280, d.h + ev.clientY - d.sy) });
    };
    const up = () => { drag.current = null; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('is-dragging'); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    document.body.classList.add('is-dragging');
  }

  const style = mode === 'floating' ? { left: pos.x, top: pos.y, width: size.w, height: size.h } : undefined;

  return (
    <section className={`panel panel-${mode} ${className}`} style={style} aria-label={typeof title === 'string' ? title : undefined}>
      <header className="panel-head" onPointerDown={startMove}>
        <div className="panel-title">
          <strong>{title}</strong>
          {subtitle && <span>{subtitle}</span>}
        </div>
        <div className="panel-actions">
          {actions}
          {onModeChange && (
            mode === 'floating'
              ? <IconButton icon="popIn" label="Pop in (dock panel)" onClick={() => onModeChange('docked')} />
              : <IconButton icon="popOut" label="Pop out (floating window)" onClick={() => onModeChange('floating')} />
          )}
          {onModeChange && (
            mode === 'max'
              ? <IconButton icon="minimize" label="Exit full view" onClick={() => onModeChange('docked')} />
              : <IconButton icon="maximize" label="Full view" onClick={() => onModeChange('max')} />
          )}
          {onClose && <IconButton icon="close" label="Close panel" onClick={onClose} />}
        </div>
      </header>
      <div className="panel-body">{children}</div>
      {mode === 'floating' && <div className="panel-resize" onPointerDown={startResize} aria-hidden="true" />}
    </section>
  );
}
