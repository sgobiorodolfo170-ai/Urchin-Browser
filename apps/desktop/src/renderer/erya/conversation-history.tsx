import { EryaMarkdown } from './markdown';
import { EryaTaskHistoryControls } from './task-history-controls';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import './conversation-history.css';
import './raised-surface.css';

interface Turn {
  id: string;
  prompt: string;
  reply: string;
}
export function EryaConversationHistory({
  data,
  onChange,
}: {
  data?: EryaPreviewData | null;
  onChange?: (data: EryaPreviewData) => void;
}) {
  const turns: Turn[] = [
    ...(data?.chats ?? []).map((m) => ({
      id: 'chat:' + m.id,
      prompt: m.prompt,
      reply:
        m.response ??
        m.error ??
        (m.state === 'awaiting_approval'
          ? '等待外发确认'
          : m.state === 'running'
            ? '正在回复…'
            : '已取消'),
    })),
    ...(data?.tasks ?? []).map((t) => ({
      id: 'task:' + t.id,
      prompt: t.goal,
      reply: [t.state, t.noteResult?.title, t.approval?.title, t.approval?.content]
        .filter(Boolean)
        .join('\n'),
    })),
  ];
  const scrollRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const turnRefs = useRef(new Map<string, HTMLElement>());
  const [active, setActive] = useState(0);
  const [lens, setLens] = useState<number | null>(null);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [previewStyle, setPreviewStyle] = useState<CSSProperties>({});
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keepPreview = () => clearTimeout(closeTimer.current);
  const closePreview = () => {
    keepPreview();
    closeTimer.current = setTimeout(() => {
      setLens(null);
      setPreviewIndex(null);
    }, 180);
  };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const current = previewIndex === null ? undefined : turns[previewIndex];
  useLayoutEffect(() => {
    if (previewIndex === null) return;
    const rail = railRef.current;
    // 会话区已并入输入弹窗：预览相对弹窗本体右缘定位（落在气泡预留带内）。
    const panel = rail?.closest('.erya-composer');
    if (!rail || !panel) return;
    const bounds = rail.getBoundingClientRect(),
      panelBounds = panel.getBoundingClientRect();
    setPreviewStyle({
      left: panelBounds.right + 8,
      top: Math.max(
        8,
        Math.min(
          window.innerHeight - 248,
          bounds.top + ((previewIndex + 0.5) / Math.max(1, turns.length)) * bounds.height - 60,
        ),
      ),
    });
  }, [previewIndex, turns.length]);
  const reveal = (index: number) => {
    keepPreview();
    setLens(index);
    setPreviewIndex(index);
  };
  const jump = (index: number) => {
    setActive(index);
    turnRefs.current.get(turns[index]!.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const neighbors =
    lens === null
      ? []
      : turns
          .map((turn, index) => ({ turn, index }))
          .slice(
            Math.max(0, Math.min(lens - 2, turns.length - 5)),
            Math.max(0, Math.min(lens - 2, turns.length - 5)) + 5,
          );
  return (
    <div className="erya-history-body">
      <div
        className="erya-history-scroll"
        ref={scrollRef}
        onScroll={() => {
          const scroller = scrollRef.current;
          if (!scroller) return;
          const index = turns.findIndex((turn) => {
            const node = turnRefs.current.get(turn.id);
            return node && node.offsetTop + node.offsetHeight > scroller.scrollTop + 8;
          });
          if (index >= 0) setActive(index);
        }}
      >
        {data && <EryaTaskHistoryControls data={data} onChange={onChange} />}
        {!turns.length && <p>暂无会话</p>}
        {turns.map((turn, index) => (
          <article
            className="erya-history-turn"
            key={turn.id}
            aria-label={`第 ${index + 1} 轮会话`}
            ref={(node) => {
              if (node) turnRefs.current.set(turn.id, node);
              else turnRefs.current.delete(turn.id);
            }}
          >
            <div className="erya-history-message erya-history-user" aria-label="用户消息">
              <EryaMarkdown source={turn.prompt} />
            </div>
            <div className="erya-history-message erya-history-assistant" aria-label="二丫回复">
              <EryaMarkdown source={turn.reply} />
            </div>
          </article>
        ))}
      </div>
      {turns.length > 0 && (
        <nav
          className="erya-prompt-rail"
          aria-label="提示词定位"
          ref={railRef}
          style={{ height: `${Math.min(160, turns.length * 5)}px` }}
          onMouseLeave={closePreview}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
              closePreview();
            }
          }}
          onMouseMove={(e) => {
            if ((e.target as HTMLElement).closest('.erya-prompt-lens')) return;
            const bounds = e.currentTarget.getBoundingClientRect();
            const index = Math.max(
              0,
              Math.min(
                turns.length - 1,
                Math.floor(((e.clientY - bounds.top) / Math.max(1, bounds.height)) * turns.length),
              ),
            );
            reveal(index);
          }}
        >
          <div className="erya-prompt-bars">
            {turns.map((turn, index) => (
              <button
                type="button"
                className="erya-prompt-bar"
                key={turn.id}
                aria-label={`定位第 ${index + 1} 条提示词`}
                aria-current={active === index ? 'location' : undefined}
                onFocus={() => reveal(index)}
                onClick={() => jump(index)}
              >
                <span style={{ width: `${Math.min(100, 35 + turn.prompt.length)}%` }} />
              </button>
            ))}
          </div>
          {lens !== null && (
            <div
              className="erya-prompt-lens"
              aria-label="放大提示词定位"
              style={{
                top:
                  turns.length * 5 < 116
                    ? '50%'
                    : `clamp(58px, ${((lens + 0.5) / turns.length) * 100}%, calc(100% - 58px))`,
              }}
            >
              {neighbors.map(({ turn, index }) => (
                <button
                  type="button"
                  key={turn.id}
                  aria-label={`跳转第 ${index + 1} 条提示词`}
                  aria-current={active === index ? 'location' : undefined}
                  onMouseEnter={() => setPreviewIndex(index)}
                  onFocus={() => setPreviewIndex(index)}
                  onClick={() => jump(index)}
                >
                  <small>{index + 1}</small>
                  <span style={{ width: `${Math.min(100, 35 + turn.prompt.length)}%` }} />
                </button>
              ))}
            </div>
          )}
        </nav>
      )}
      {current &&
        createPortal(
          <aside
            className="erya-prompt-preview"
            role="tooltip"
            aria-label="提示词预览"
            style={previewStyle}
            tabIndex={0}
            onMouseEnter={keepPreview}
            onMouseLeave={closePreview}
            onFocus={keepPreview}
            onBlur={closePreview}
          >
            <small>第 {previewIndex! + 1} 条提示词</small>
            <EryaMarkdown source={current.prompt} />
          </aside>,
          document.body,
        )}
    </div>
  );
}
