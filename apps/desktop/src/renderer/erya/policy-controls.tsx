import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Check as Tick } from 'lucide-react';
import type { EryaPreviewData } from '../../shared/erya-preview-contract';
import {
  ERYA_MODE_LABELS,
  ERYA_PROJECTS,
  policyRefKey,
  projectCovers,
  type EryaPolicyConfig,
  type EryaPolicyCatalog,
} from '../../shared/erya-policy';
import { preview, previewError } from './preview-client';
import './policy-controls.css';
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
  const [panel, setPanel] = useState<'mode' | 'projects' | null>(null);
  const [groupId, setGroupId] = useState('');
  const [category, setCategory] = useState('');
  const [draft, setDraft] = useState<EryaPolicyConfig | null>(null);
  const base = useRef('');
  const catalog = useRef<EryaPolicyCatalog>([]);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [style, setStyle] = useState<CSSProperties>({});
  const close = () => {
    setPanel(null);
    setGroupId('');
    setCategory('');
  };
  useEffect(() => {
    if (!panel) return;
    const outside = (event: Event) => {
      if (
        !menu.current?.contains(event.target as Node) &&
        !trigger.current?.contains(event.target as Node)
      )
        close();
    };
    const blur = () => close();
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      trigger.current?.focus();
    };
    document.addEventListener('keydown', escape, true);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('blur', blur);
    window.addEventListener('resize', blur);
    return () => {
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('blur', blur);
      window.removeEventListener('resize', blur);
    };
  }, [panel]);
  const policy = data.policy;
  if (!policy) return null;
  const open = (kind: 'mode' | 'projects', button: HTMLButtonElement) => {
    if (saving.current) return;
    if (panel === kind) {
      close();
      return;
    }
    const bounds = button.getBoundingClientRect();
    setStyle({
      left: Math.max(
        8,
        Math.min(bounds.left, window.innerWidth - (kind === 'projects' ? 600 : 220)),
      ),
      bottom: window.innerHeight - bounds.top + 8,
      maxHeight: Math.max(80, bounds.top - 16),
    });
    trigger.current = button;
    setDraft(structuredClone(policy.config));
    base.current = policy.revision;
    catalog.current = data.policyCatalog ?? [];
    setError('');
    setGroupId('');
    setCategory('');
    setPanel(kind);
  };
  const save = async (config: EryaPolicyConfig, dismiss = false) => {
    if (saving.current) return;
    const previous = draft;
    setDraft(config);
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const resources = catalog.current
        .filter((c) => config.resources.some((r) => policyRefKey(r) === policyRefKey(c.resource)))
        .map((c) => c.resource);
      const next = await preview({
        action: 'policy.set',
        workspaceId: data.workspaceId,
        expectedRevision: base.current,
        config: { ...config, projects: [...new Set(config.projects)], resources },
      });
      if (next.policy) {
        base.current = next.policy.revision;
        setDraft(next.policy.config);
      }
      onChange(next);
      if (dismiss) {
        close();
        trigger.current?.focus();
      }
    } catch (e) {
      setDraft(previous);
      setError(previewError(e));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const selected = (entries: EryaPolicyCatalog) =>
    entries.filter((e) =>
      draft?.resources.some((r) => policyRefKey(r) === policyRefKey(e.resource)),
    ).length;
  /** 类别是否已整体授权（项目授权覆盖当前与未来对象）。 */
  const granted = (categories: readonly string[]) =>
    categories.length > 0 && categories.every((id) => draft?.projects.includes(id));
  const toggle = (entries: EryaPolicyCatalog, categories: readonly string[]) => {
    if (!draft || !categories.length) return;
    const keys = new Set(entries.map((e) => policyRefKey(e.resource)));
    const all = granted(categories) || (entries.length > 0 && selected(entries) === entries.length);
    void save({
      ...draft,
      projects: all
        ? draft.projects.filter((id) => !categories.includes(id))
        : [...draft.projects.filter((id) => !categories.includes(id)), ...categories],
      // 对象级引用与类别授权不并存：授权类别时清理冗余对象，撤销时一并收回。
      resources: draft.resources.filter((r) => !keys.has(policyRefKey(r))),
    });
  };
  const check = (name: string, entries: EryaPolicyCatalog, categories: readonly string[]) => {
    const all = granted(categories) || (entries.length > 0 && selected(entries) === entries.length);
    return (
      <Check
        aria-label={'授权' + name}
        checked={all}
        mixed={
          !all &&
          ((draft?.projects.some((id) => categories.includes(id)) ?? false) ||
            selected(entries) > 0)
        }
        disabled={busy}
        onChange={() => toggle(entries, categories)}
      />
    );
  };
  const toggleObject = (entry: EryaPolicyCatalog[number]) => {
    if (!draft) return;
    const key = policyRefKey(entry.resource);
    const has = draft.resources.some((r) => policyRefKey(r) === key);
    void save({
      ...draft,
      resources: has
        ? draft.resources.filter((r) => policyRefKey(r) !== key)
        : [...draft.resources, entry.resource],
    });
  };
  const group = ERYA_PROJECTS.find((g) => g.id === groupId);
  const objects = category ? catalog.current.filter((c) => c.category === category) : [];
  return (
    <>
      <button
        type="button"
        aria-label="二丫权限等级"
        data-policy-revision={policy.revision}
        aria-haspopup="dialog"
        aria-expanded={panel === 'mode'}
        onClick={(e) => open('mode', e.currentTarget)}
      >
        {ERYA_MODE_LABELS[policy.config.mode]}
      </button>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={panel === 'projects'}
        onClick={(e) => open('projects', e.currentTarget)}
      >
        项目授权
      </button>
      {panel &&
        draft &&
        createPortal(
          <div
            ref={menu}
            className="erya-policy-dialog"
            style={style}
            role="dialog"
            aria-label={panel === 'mode' ? '二丫权限等级' : '项目授权'}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                close();
                trigger.current?.focus();
              }
            }}
          >
            <div className="erya-policy-menu">
              {panel === 'mode' ? (
                (Object.keys(ERYA_MODE_LABELS) as EryaPolicyConfig['mode'][]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={draft.mode === mode}
                    disabled={busy}
                    onClick={() => void save({ ...draft, mode }, true)}
                  >
                    <span>{ERYA_MODE_LABELS[mode]}</span>
                    {draft.mode === mode && <Tick size={14} />}
                  </button>
                ))
              ) : (
                <>
                  {ERYA_PROJECTS.map((g) => {
                    const entries = catalog.current.filter((c) =>
                      g.children.some((child) => child.id === c.category),
                    );
                    return (
                      <div className="erya-policy-row" key={g.id}>
                        {check(
                          g.name,
                          entries,
                          g.children.map((child) => child.id),
                        )}
                        <button
                          type="button"
                          aria-haspopup="menu"
                          aria-expanded={groupId === g.id}
                          onClick={() => {
                            setGroupId(groupId === g.id ? '' : g.id);
                            setCategory('');
                          }}
                        >
                          {g.name}
                          <ChevronRight size={14} />
                        </button>
                      </div>
                    );
                  })}
                  <hr />
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={draft.allowOutbound}
                      onChange={(e) => void save({ ...draft, allowOutbound: e.target.checked })}
                    />
                    允许外发
                  </label>
                  {draft.mode === 'full' && (
                    <label>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={draft.preauthorizeBatch}
                        onChange={(e) =>
                          void save({ ...draft, preauthorizeBatch: e.target.checked })
                        }
                      />
                      批量位置调整
                    </label>
                  )}
                </>
              )}
              {error && <p role="alert">{error}</p>}
            </div>
            {panel === 'projects' && group && (
              <div className="erya-policy-menu" role="menu" aria-label={group.name + '授权选项'}>
                {group.children.map((child) => {
                  const entries = catalog.current.filter((c) => c.category === child.id);
                  return (
                    <div className="erya-policy-row" key={child.id}>
                      {check(child.name, entries, [child.id])}
                      <button
                        type="button"
                        aria-haspopup="menu"
                        aria-expanded={category === child.id}
                        onClick={() => setCategory(category === child.id ? '' : child.id)}
                      >
                        {child.name}
                        <ChevronRight size={14} />
                      </button>
                      {'unavailable' in child && (
                        <span className="erya-policy-hint">{child.unavailable}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {panel === 'projects' && category && (
              <div
                className="erya-policy-menu erya-policy-objects"
                role="menu"
                aria-label="授权对象"
              >
                {objects.length ? (
                  objects.map((entry) => {
                    const covered = projectCovers(draft.projects, entry.resource);
                    return (
                      <label key={policyRefKey(entry.resource)}>
                        <Check
                          aria-label={'授权对象：' + entry.label}
                          checked={covered || selected([entry]) === 1}
                          disabled={busy || covered}
                          onChange={() => toggleObject(entry)}
                        />
                        <span>{entry.label}</span>
                      </label>
                    );
                  })
                ) : (
                  <p className="erya-policy-hint">
                    当前没有对象；类别授权开启后，新出现的对象也会被覆盖。
                  </p>
                )}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
