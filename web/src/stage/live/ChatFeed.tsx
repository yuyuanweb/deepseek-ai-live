import type { DanmakuItem } from '@bcdh/shared';

function Line({ item, focused, answered }: { item: DanmakuItem; focused: boolean; answered: boolean }) {
  return (
    <li className={`chat__line chat__line--${item.kind} ${focused ? 'is-focused' : ''} ${answered ? 'is-answered' : ''}`}>
      {focused && <span className="chat__badge">▶ 回复中</span>}
      <span className="chat__name">{item.userName}</span>
      {item.kind === 'superchat' && <span className="chat__sc">¥{item.valueCny}</span>}
      <span className="chat__text">{item.text}</span>
      {answered && !focused && <span className="chat__done">✓</span>}
    </li>
  );
}

/** 最新的这几条一定在画面里，正在回答的弹幕不在其中时就钉到顶上 */
const SURE_VISIBLE = 4;

/**
 * 弹幕：在右侧信息卡下面，像直播平台的聊天区一样从下往上滚，放不下时裁掉最旧的。
 * 正在回答的弹幕高亮并标「▶ 回复中」；已经被新弹幕挤上去（可能被裁掉）的，钉在弹幕区顶上，不参与裁剪，
 * 观众总能看到 AI 在回哪条。回答完打 ✓。
 */
export function ChatFeed({ items, focusIds, answeredIds, visible = 12 }: { items: DanmakuItem[]; focusIds: string[]; answeredIds: Set<string>; visible?: number }) {
  const recent = items.slice(-SURE_VISIBLE);
  const pinned = items.filter((item) => focusIds.includes(item.id) && !recent.includes(item)).slice(-2);
  const shown = items.slice(-visible).filter((item) => !pinned.includes(item));
  return (
    <>
      {pinned.length > 0 && (
        <ul className="chat chat--pinned">
          {pinned.map((item) => (
            <Line key={item.id} item={item} focused answered={false} />
          ))}
        </ul>
      )}
      <div className="chat-scroll">
        <ul className="chat chat-box">
          {shown.map((item) => (
            <Line key={item.id} item={item} focused={focusIds.includes(item.id)} answered={answeredIds.has(item.id)} />
          ))}
        </ul>
      </div>
    </>
  );
}
