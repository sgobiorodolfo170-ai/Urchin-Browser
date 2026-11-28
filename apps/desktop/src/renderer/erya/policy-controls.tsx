import { useRef, useState } from 'react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import {
  ERYA_MODE_LABELS,
  ERYA_PROJECTS,
  policyRefKey,
  type EryaPolicyConfig,
  type EryaPolicyCatalog,
} from '../../shared/erya-policy';
import { preview, previewError } from './preview-client';
import './policy-controls.css';

const descriptions = {
  chat: '问答和公开搜索，不读取项目。',
  read: '读取已选对象，分析与拟稿，不写入。',
  autonomous: '读写已授权对象；风险操作经独立模型审核，拿不准时询问。',
  full: '同一授权范围；可预授权有限批量操作，禁止灾难级操作。',
};
function Check({
  checked,
  mixed,
  ...props
}: {
  checked: boolean;
  mixed?: boolean;
  disabled?: boolean;
  onChange: () => void;
  'aria-label': string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      aria-checked={mixed ? 'mixed' : checked}
      ref={(node) => {
        if (node) node.indeterminate = !!mixed;
      }}
      {...props}
    />
  );
}
export function EryaPolicyControls({
  data,
  onChange,
}: {
  data: EryaPreviewData;
  onChange: (data: EryaPreviewData) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    trigger = useRef<HTMLButtonElement | null>(null);
  const [panel, setPanel] = useState<'mode' | 'projects'>('mode');
  const [draft, setDraft] = useState<EryaPolicyConfig | null>(null),
    [base, setBase] = useState('');
  const [catalog, setCatalog] = useState<EryaPolicyCatalog>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const policy = data.policy;
  if (!policy) return null;
  const close = () => {
    dialog.current?.close();
    trigger.current?.focus();
  };
  const open = (kind: 'mode' | 'projects', button: HTMLButtonElement) => {
    setPanel(kind);
    setDraft(structuredClone(policy.config));
    setBase(policy.revision);
    setCatalog(data.policyCatalog ?? []);
    setError('');
    trigger.current = button;
    dialog.current?.showModal();
  };
  const save = async (config: EryaPolicyConfig) => {
    setBusy(true);
    setError('');
    try {
      // Rebind only explicitly selected IDs to the versions visible when this dialog opened.
      const resources = catalog
        .filter((c) => config.resources.some((r) => policyRefKey(r) === policyRefKey(c.resource)))
        .map((c) => c.resource);
      onChange(
        await preview({
          action: 'policy.set',
          workspaceId: data.workspaceId,
          expectedRevision: base,
          config: { ...config, resources },
        }),
      );
      close();
    } catch (e) {
      setError(previewError(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = (entries: EryaPolicyCatalog) => {
    if (!draft) return;
    const keys = new Set(entries.map((e) => policyRefKey(e.resource)));
    const all = entries.every((e) =>
      draft.resources.some((r) => policyRefKey(r) === policyRefKey(e.resource)),
    );
    setDraft({
      ...draft,
      resources: [
        ...draft.resources.filter((r) => !keys.has(policyRefKey(r))),
        ...(all ? [] : entries.map((e) => e.resource)),
      ],
    });
  };
  const selected = (entries: EryaPolicyCatalog) =>
    entries.filter((e) =>
      draft?.resources.some((r) => policyRefKey(r) === policyRefKey(e.resource)),
    ).length;
  return (
    <>
      <button
        type="button"
        aria-label="二丫权限等级"
        data-policy-revision={policy.revision}
        aria-haspopup="dialog"
        aria-expanded={panel === 'mode' && !!draft && dialog.current?.open}
        onClick={(e) => open('mode', e.currentTarget)}
      >
        {ERYA_MODE_LABELS[policy.config.mode]}
      </button>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={panel === 'projects' && !!draft && dialog.current?.open}
        onClick={(e) => open('projects', e.currentTarget)}
      >
        项目授权
      </button>
      <dialog
        ref={dialog}
        className="erya-policy-dialog"
        onKeyDown={(event) => event.stopPropagation()}
        aria-label={panel === 'mode' ? '二丫权限等级' : '项目授权'}
        onClose={() => {
          setDraft(null);
          trigger.current?.focus();
        }}
      >
        <div className="erya-policy-heading">
          <strong>{panel === 'mode' ? '权限等级' : '项目授权'}</strong>
          <button type="button" aria-label="关闭权限弹窗" onClick={close}>
            关闭
          </button>
        </div>
        {draft &&
          (panel === 'mode' ? (
            <div className="erya-policy-modes" role="group" aria-label="选择权限等级">
              {(Object.keys(ERYA_MODE_LABELS) as EryaPolicyConfig['mode'][]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={draft.mode === mode}
                  disabled={busy}
                  onClick={() => setDraft({ ...draft, mode })}
                >
                  <span>
                    {ERYA_MODE_LABELS[mode]}
                    {draft.mode === mode ? ' ✓' : ''}
                  </span>
                  <small>{descriptions[mode]}</small>
                </button>
              ))}
              <p>切换会停止在途任务。项目范围不会随等级扩大。</p>
            </div>
          ) : (
            <div className="erya-policy-projects">
              <p>处理方：{data.model?.settings.endpoint ?? '尚未选择模型'}</p>
              <p>
                仅授权下列已列出的对象，不包含以后新增的对象。资料可交由当前所选模型处理；扩大范围在此确认一次。
              </p>
              {draft.mode === 'chat' && (
                <p role="status">当前为仅对话。勾选只作预设，项目工具不会启用。</p>
              )}
              {ERYA_PROJECTS.map((group) => {
                const entries = catalog.filter((c) =>
                  group.children.some((child) => child.id === c.category),
                );
                const count = selected(entries);
                return (
                  <fieldset key={group.id}>
                    <legend>
                      <Check
                        aria-label={'授权' + group.name}
                        checked={entries.length > 0 && count === entries.length}
                        mixed={count > 0 && count < entries.length}
                        disabled={!entries.length || busy}
                        onChange={() => toggle(entries)}
                      />
                      {group.name}
                    </legend>
                    {group.children.map((child) => {
                      const children = catalog.filter((c) => c.category === child.id),
                        n = selected(children);
                      const reason =
                        'unavailable' in child
                          ? child.unavailable
                          : children.length
                            ? ''
                            : '暂无可授权对象';
                      return (
                        <details key={child.id}>
                          <summary>
                            <span onClick={(e) => e.stopPropagation()}>
                              <Check
                                aria-label={'授权' + child.name}
                                checked={children.length > 0 && n === children.length}
                                mixed={n > 0 && n < children.length}
                                disabled={!children.length || busy}
                                onChange={() => toggle(children)}
                              />
                            </span>
                            {child.name}
                            {reason && <small> · {reason}</small>}
                          </summary>
                          {children.map((entry) => (
                            <label key={policyRefKey(entry.resource)}>
                              <Check
                                aria-label={'授权对象：' + entry.label}
                                checked={selected([entry]) === 1}
                                disabled={busy}
                                onChange={() => toggle([entry])}
                              />
                              <span>
                                {entry.label}
                                <small>
                                  {entry.resource.scope === 'profile' ? '档案级' : '当前工作区'} ·{' '}
                                  {entry.resource.resourceType}
                                </small>
                              </span>
                            </label>
                          ))}
                        </details>
                      );
                    })}
                  </fieldset>
                );
              })}
              <p>
                修改单条笔记、任务或便签时，需同时勾选其所属笔记本、任务清单或画布。版本变化后需重新授权。
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={draft.allowOutbound}
                  onChange={(e) => setDraft({ ...draft, allowOutbound: e.target.checked })}
                />
                允许已授权内容外发给当前模型；公开搜索查询也属于外发
              </label>
              <label>
                有效范围
                <select
                  aria-label="授权有效范围"
                  value={draft.scope}
                  onChange={(e) =>
                    setDraft({ ...draft, scope: e.target.value as 'task' | 'session' })
                  }
                >
                  <option value="task">当前任务</option>
                  <option value="session">本次会话</option>
                </select>
              </label>
              <label>
                有效期
                <select
                  aria-label="授权有效期"
                  value={draft.durationMinutes}
                  onChange={(e) => setDraft({ ...draft, durationMinutes: Number(e.target.value) })}
                >
                  {[5, 15, 30, 60].map((n) => (
                    <option key={n} value={n}>
                      {n}分钟
                    </option>
                  ))}
                </select>
              </label>
              {draft.mode === 'full' && (
                <label>
                  <input
                    type="checkbox"
                    checked={draft.preauthorizeBatch}
                    onChange={(e) => setDraft({ ...draft, preauthorizeBatch: e.target.checked })}
                  />
                  预授权所选画布最多4张文字便签的位置调整
                </label>
              )}
              <p>
                最多8次模型调用、16次工具调用。风险审核使用当前模型的独立上下文；审核不可用时交由你判断。超限暂停。
              </p>
              <p>
                当前额度：模型 {policy.modelCalls}/8 · 工具 {policy.toolCalls}/16；
                {policy.used && draft.scope === 'task'
                  ? '当前任务授权已使用，请重新确认。'
                  : '授权到期后停止新操作。'}
              </p>
              {policy.review && (
                <p role="status">
                  最近审核：{policy.review.decision} · {policy.review.reason}
                </p>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void save({ ...draft, mode: 'chat', resources: [] })}
              >
                撤销所有项目授权
              </button>
            </div>
          ))}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button type="button" disabled={busy || !draft} onClick={() => draft && void save(draft)}>
            {busy ? '正在应用…' : '确认授权范围'}
          </button>
        </footer>
      </dialog>
    </>
  );
}
