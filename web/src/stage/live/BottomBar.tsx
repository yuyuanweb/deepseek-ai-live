import type { ResourceView, StageLayout } from '@bcdh/shared';
import { resourceIcon } from './icons';

/**
 * 底部常驻推荐区：鱼皮一条龙导航 + 产品滚动条。
 * 大肥鱼口播推荐某个产品时，滚动停下、这个产品高亮放大，和她说的话对上。
 */
export function BottomBar({ showcase, layout }: { showcase: ResourceView[]; layout: StageLayout }) {
  const spotlight = layout.spotlightResource ?? showcase.find((r) => r.id === layout.spotlightId);
  const track = (copy: string) =>
    showcase.map((r) => (
      <span key={`${copy}${r.id}`} className="bar__chip">
        <img src={resourceIcon(r.id)} alt="" />
        <b>{r.name}</b>
        <span>{r.link}</span>
      </span>
    ));
  return (
    <footer className="bar">
      <div className="bar__hub">
        <b>dogyupi.com</b>
        <span>学编程做项目 · 找工作拿 Offer · 学 AI 做产品一条龙</span>
      </div>
      {spotlight ? (
        <div className="bar__spotlight" key={spotlight.id}>
          <img src={resourceIcon(spotlight.id)} alt="" />
          <b>{spotlight.name}</b>
          <span>{spotlight.tagline}</span>
          <em>{spotlight.link}</em>
        </div>
      ) : (
        <div className="bar__viewport">
          <div className="bar__track">
            {track('a')}
            {track('b')}
          </div>
        </div>
      )}
    </footer>
  );
}
