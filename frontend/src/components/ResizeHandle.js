import React, { useRef } from 'react';

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export default function ResizeHandle({
  value,
  min,
  max,
  onChange,
  label,
  reverse = false,
  className = '',
}) {
  const drag = useRef(null);
  const direction = reverse ? -1 : 1;

  function handlePointerDown(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startValue: value };
  }

  function handlePointerMove(event) {
    if (!drag.current) return;
    const delta = (event.clientX - drag.current.startX) * direction;
    onChange(clamp(drag.current.startValue + delta, min, max));
  }

  function handleKeyDown(event) {
    const step = event.shiftKey ? 50 : 20;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const arrowDirection = event.key === 'ArrowRight' ? 1 : -1;
      event.preventDefault();
      onChange(clamp(value + arrowDirection * step * direction, min, max));
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      onChange(event.key === 'Home' ? min : max);
    }
  }

  return (
    <div
      className={`resize-handle ${className}`.trim()}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      aria-valuetext={`${Math.round(value)} pixels`}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={() => { drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={handleKeyDown}
    />
  );
}
