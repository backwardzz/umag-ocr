import { useEffect, useRef } from 'react';

/**
 * Фон тёмной темы: в середине темнота, по краям неровно светится индиго (стили — «глубина» в styles.css).
 * Слои сдвигаются за курсором на разное расстояние — от этого ощущение пространства.
 * На телефоне и при «уменьшить движение» фон неподвижен.
 */
export function Depth() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!window.matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) return;
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        ref.current?.style.setProperty('--px', (e.clientX / window.innerWidth - 0.5).toFixed(3));
        ref.current?.style.setProperty('--py', (e.clientY / window.innerHeight - 0.5).toFixed(3));
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener('pointermove', onMove); };
  }, []);
  return (
    <div className="depth" ref={ref} aria-hidden="true">
      <div className="depth__layer depth__layer--far"><i className="depth__glow depth__glow--a" /><i className="depth__glow depth__glow--b" /></div>
      <div className="depth__layer depth__layer--near"><i className="depth__glow depth__glow--c" /><i className="depth__glow depth__glow--d" /></div>
      <div className="depth__layer depth__layer--void" />
      <div className="depth__grain" />
    </div>
  );
}
