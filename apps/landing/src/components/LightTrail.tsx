import { useEffect, useRef } from 'react';
import { useReducedMotion } from 'motion/react';

export function LightTrail() {
  const ref = useRef<SVGSVGElement>(null);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    const svg = ref.current;
    const main = svg?.parentElement;
    const hero = main?.querySelector('.hero');
    const rail = svg?.querySelector('path');
    const glow = svg?.querySelector('circle');
    const halo = svg?.querySelector('#halo');
    if (!svg || !main || !hero || !rail || !glow || !halo) return;

    let start = 0;
    let corner = 0;
    let heroHeight = 0;
    const move = () => {
      if (heroHeight === 0) return;
      // Reach the left edge while the bend is still visible, then follow the margin.
      const offset = reduceMotion ? 0 : Math.max(0, window.scrollY);
      const bend = Math.max(heroHeight * 0.5, heroHeight - window.innerHeight * 0.45);
      const distance =
        offset < bend ? start + (corner - start) * (offset / bend) : corner + offset - bend;
      const point = rail.getPointAtLength(distance);
      for (const element of [glow, halo]) {
        element.setAttribute('cx', String(point.x));
        element.setAttribute('cy', String(point.y));
      }
    };
    const observer = new ResizeObserver(() => {
      const width = svg.clientWidth;
      const left = Math.round(width * 0.03);
      heroHeight = hero.clientHeight;
      const turn = Math.min(78, width * 0.052);
      const y = heroHeight - turn - 24;
      const path = `M${width} ${y - turn} h${-left} l${-turn} ${turn} H${width * 0.55} l${-turn} ${turn} H${left + 24} l-24 24 V${svg.clientHeight}`;
      rail.setAttribute('d', path);
      corner = rail.getTotalLength() - (svg.clientHeight - heroHeight);
      start = width * 0.33;
      move();
    });
    observer.observe(main);
    observer.observe(hero);
    if (!reduceMotion) window.addEventListener('scroll', move, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', move);
    };
  }, [reduceMotion]);

  return (
    <svg ref={ref} className="light-trail" aria-hidden="true" fill="none">
      <defs>
        <linearGradient id="rail-color" gradientUnits="userSpaceOnUse" x1="0%" x2="100%">
          <stop stopColor="#ff5929" stopOpacity=".4" />
          <stop offset=".6" stopColor="#ff5929" />
          <stop offset="1" stopColor="#ff956e" />
        </linearGradient>
        <radialGradient id="halo" gradientUnits="userSpaceOnUse" r="155">
          <stop stopColor="#fff5df" />
          <stop offset=".18" stopColor="#ff936a" />
          <stop offset="1" stopColor="#ff5929" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="spark">
          <stop stopColor="#fff" />
          <stop offset=".1" stopColor="#fff1d2" />
          <stop offset=".2" stopColor="#ff5929" />
          <stop offset=".48" stopColor="#ff5929" stopOpacity=".32" />
          <stop offset="1" stopColor="#ff5929" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path id="rail" />
      <use href="#rail" stroke="url(#rail-color)" strokeWidth="1.5" />
      <use href="#rail" y="6" opacity=".22" stroke="url(#rail-color)" />
      <use href="#rail" stroke="url(#halo)" strokeWidth="2" />
      <circle r="21" fill="url(#spark)" />
    </svg>
  );
}
