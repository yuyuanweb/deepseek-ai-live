import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { BoardImage, LessonBoard } from '@bcdh/shared';

function BoardPhoto({ image }: { image: BoardImage }) {
  const [broken, setBroken] = useState(false);
  return (
    <figure className={image.shot ? 'chalk__photo chalk__photo--shot' : image.wide ? 'chalk__photo chalk__photo--wide' : 'chalk__photo'}>
      {broken ? <div className="chalk__photo-missing">二维码在直播间简介里～</div> : <img src={image.src} alt="" onError={() => setBroken(true)} />}
      {!image.wide && <figcaption>{image.caption}</figcaption>}
    </figure>
  );
}

/** 内容超出黑板时整体缩小字号，避免最后几行看不见 */
function useFitBoard(id: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      const surface = el?.parentElement;
      if (!el || !surface) return;
      for (let scale = 1; scale >= 0.6; scale -= 0.05) {
        el.style.setProperty('--fit', scale.toFixed(2));
        if (surface.scrollHeight <= surface.clientHeight) break;
      }
    };
    fit();
    void document.fonts.ready.then(fit);
    const el = ref.current;
    el?.addEventListener('load', fit, true);
    return () => el?.removeEventListener('load', fit, true);
  }, [id]);
  return ref;
}

function Lesson({ board }: { board: LessonBoard }) {
  const ref = useFitBoard(board.id);
  return (
    <div className="chalk__lesson" key={board.id} ref={ref}>
      {board.question && (
        <div className="chalk__question">
          @{board.question.userName}：{board.question.text}
        </div>
      )}
      <h2 className="chalk__title">{board.title}</h2>
      <div className={board.image?.shot ? 'chalk__body chalk__body--stack' : 'chalk__body'}>
        {board.points.length > 0 && (
          <ol className="chalk__points">
            {board.points.map((point, i) => (
              <li key={i} style={{ '--i': i } as CSSProperties}>
                {point}
              </li>
            ))}
          </ol>
        )}
        {board.image && <BoardPhoto key={board.image.src} image={board.image} />}
      </div>
      {board.code && (
        <pre className="chalk__code" style={{ '--i': board.points.length } as CSSProperties}>
          {board.code}
        </pre>
      )}
      {board.link && (
        <div className="chalk__link" style={{ '--i': board.points.length + 1 } as CSSProperties}>
          <span>{board.link.name}</span>
          <b>{board.link.url}</b>
        </div>
      )}
    </div>
  );
}

/** 挂在墙上的小黑板：讲解要点、贴图片 */
export function Chalkboard({ board }: { board: LessonBoard | null }) {
  return (
    <section className="chalk">
      <div className="chalk__surface">{board && <Lesson board={board} />}</div>
      <div className="chalk__ledge">
        <i />
        <i />
      </div>
    </section>
  );
}
