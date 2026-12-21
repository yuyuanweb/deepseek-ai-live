import type { CSSProperties } from 'react';
import type { EffectKind } from './pose-config';

interface ParticleSpec {
  glyphs: string[];
  count: number;
}

/** 头顶特效：每种特效是一组循环飘动的小字符，位置和延迟错开 */
const PARTICLES: Record<Exclude<EffectKind, 'none'>, ParticleSpec> = {
  hearts: { glyphs: ['♥'], count: 6 },
  sparkles: { glyphs: ['✦', '✧'], count: 5 },
  tears: { glyphs: [''], count: 4 },
  question: { glyphs: ['?'], count: 3 },
  exclaim: { glyphs: ['!'], count: 2 },
  music: { glyphs: ['♪', '♫'], count: 4 },
  zzz: { glyphs: ['Z', 'z'], count: 3 },
  rice: { glyphs: [''], count: 7 },
  confetti: { glyphs: [''], count: 14 },
  code: { glyphs: ['</>', '{ }', ';', '()'], count: 4 },
};

export function AvatarEffect({ kind }: { kind: EffectKind }) {
  if (kind === 'none') return null;
  const { glyphs, count } = PARTICLES[kind];
  return (
    <div className={`fx fx--${kind}`} aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className="fx__p" style={{ '--i': i, '--n': count } as CSSProperties}>
          {glyphs[i % glyphs.length]}
        </span>
      ))}
    </div>
  );
}
