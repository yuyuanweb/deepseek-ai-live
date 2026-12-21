import type { StageLayout } from '@bcdh/shared';

const GUIDE = [
  ['提问', '弹幕问编程、AI 问题，我写黑板讲'],
  ['互动', '喂饭、摸摸头、戳一戳、比心、抱抱'],
  ['写代码', '「帮我写个贪吃蛇」，现场写给你玩'],
  ['指令', '换背景、擦黑板、我要加群'],
  ['插队', '礼物 / 醒目留言优先回应'],
];

/** 右侧玩法说明：默认不显示；后台临时切到「玩法」时出现在信息卡下面，过一会儿自动收起。弹幕常驻在右侧，不再单独切换 */
export function SideCard({ layout }: { layout: StageLayout }) {
  if (layout.side !== 'status') return null;
  return (
    <section className="side side--status">
      <ul className="side__guide">
        {GUIDE.map(([k, v]) => (
          <li key={k}>
            <b>{k}</b>
            <span>{v}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
