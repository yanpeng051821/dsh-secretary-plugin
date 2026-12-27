import { useText } from './locale.mjs';
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Folder, Import, Layers, MessagesSquare, RefreshCw, Search } from 'lucide-react';
import { request } from './api.mjs';
import { Button, IconButton, Modal } from './ui.jsx';

const pageSize = 40;
const workspaceName = (w,t) => !w.id ? t('全部工作区') : w.title === 'default-workspace' ? t('默认工作区') : w.title;
const sessionName = source => (source?.title || '').replace(/\s+/gu, ' ').trim().slice(0, 100).replace(/[\uD800-\uDBFF]$/u, '');
const timestamp = ({updatedAt}) => updatedAt ? Number(updatedAt) || Date.parse(updatedAt) || 0 : 0;
const date = (source,locale) => timestamp(source) > 0 ? new Date(timestamp(source)).toLocaleDateString(locale, { month:'short', day:'numeric' }) : '';

function WorkspacePicker({ workspaces, value, onChange }) {
  const t=useText();
  const choices = [{ id: '', title: '全部工作区' }, ...workspaces.values()];
  const selected = Math.max(0, choices.findIndex(w => w.id === value));
  const label = workspaceName(choices[selected],t);
  const listId = useId(), trigger = useRef(null), list = useRef(null);
  const [open, setOpen] = useState(false), [active, setActive] = useState(0);

  function show() {
    trigger.current.focus({ preventScroll: true });
    setActive(selected);
    setOpen(true);
  }
  function select(id) {
    setOpen(false);
    trigger.current.focus({ preventScroll: true });
    if (id !== value) onChange(id);
  }
  useLayoutEffect(() => {
    if (!open) return;
    // The dialog body scrolls separately. Keep the options above both scroll containers.
    const menu = list.current, button = trigger.current;
    if (menu.showPopover && !menu.matches(':popover-open')) menu.showPopover();
    const place = () => {
      const rect = button.getBoundingClientRect();
      const above = rect.top - 14, below = window.innerHeight - rect.bottom - 14;
      const maxHeight = 7 * 36 + 12; // Full rows plus menu padding and borders.
      const flip = below < Math.min(maxHeight, menu.scrollHeight) && above > below;
      menu.style.maxHeight = Math.min(maxHeight, Math.max(0, flip ? above : below)) + 'px';
      menu.style.top = (flip ? rect.top - 6 - menu.offsetHeight : rect.bottom + 6) + 'px';
      menu.style.left = Math.max(8, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    };
    const outside = e => {
      if (!button.contains(e.target) && !menu.contains(e.target)) setOpen(false);
    };
    place();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open) list.current.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  function keydown(event) {
    const key = event.key;
    if (!open && (key === 'ArrowUp' || key === 'ArrowDown')) show();
    else if (!open) return;
    else if (key === 'Escape') setOpen(false);
    else if (key === 'ArrowUp') setActive(i => Math.max(0, i - 1));
    else if (key === 'ArrowDown') setActive(i => Math.min(choices.length - 1, i + 1));
    else if (key === 'Home') setActive(0);
    else if (key === 'End') setActive(choices.length - 1);
    else if (key === 'Enter' || key === ' ') select(choices[active].id);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return <>
    <button ref={trigger} type="button" role="combobox" className="cs-workspace-trigger" aria-label={t('筛选工作区')}
      aria-describedby={listId + '-current'} aria-expanded={open} aria-controls={open ? listId : undefined} aria-activedescendant={open ? listId + '-' + active : undefined}
      onKeyDownCapture={keydown} onClick={() => open ? setOpen(false) : show()} onBlur={() => setOpen(false)}>
      <span id={listId + '-current'} title={label}>{label}</span><ChevronDown size={15} aria-hidden="true"/>
    </button>
    {open && <div id={listId} ref={list} className="cs-workspace-menu" role="listbox" aria-label={t('工作区')} tabIndex={-1} popover="manual"
      onMouseDown={e => e.preventDefault()}>
      {choices.map((w, i) => <div id={listId + '-' + i} key={w.id} role="option" aria-selected={i === selected}
        data-active={i === active} onMouseMove={() => setActive(i)} onClick={() => select(w.id)}>
        {w.id ? <Folder size={16} aria-hidden="true"/> : <Layers size={16} aria-hidden="true"/>}
        <span title={w.path ? workspaceName(w,t) + '\n' + w.path : workspaceName(w,t)}>{workspaceName(w,t)}</span>
        {i === selected && <Check size={16} aria-hidden="true"/>}
      </div>)}
    </div>}
  </>;
}

export function CreateSecretary({ close, created, openImporter, handoff, items, associate }) {
  const t=useText();
  const [available, setAvailable] = useState([]);
  const [selected, setSelected] = useState(null);
  const [compact, setCompact] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [query, setQuery] = useState(''), [scope, setScope] = useState(''), [limit, setLimit] = useState(pageSize);
  const [attempt, setAttempt] = useState(0), [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [action, setAction] = useState('');
  const busy = !!action;
  const [customName, setCustomName] = useState(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const search = useRef(null), options = useRef(null);
  const name = customName ?? sessionName(selected);
  const existing = useMemo(() => {
    const map = new Map();
    for (const item of items ?? []) {
      for (const { id, kind } of item.sources) {
        if (kind === 'dsh' && id && !map.has(id)) map.set(id, item);
      }
    }
    return map;
  }, [items]);
  const linked = selected && existing.get(selected.id);
  const workspaces = useMemo(() => new Map(available.map(s => [s.workspace.id, s.workspace])), [available]);
  const duplicates = useMemo(() => Map.groupBy(available, s => s.title), [available]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return available.filter(s => (!scope || s.workspace.id === scope) &&
      (!q || [s.title, s.id, s.cwd, s.workspace.title, workspaceName(s.workspace,t)].join(' ').toLowerCase().includes(q)));
  }, [available, scope, query,t]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    request('sources').then(rows => {
      if (!active) return;
      const sources = rows.filter(s => s.kind === 'dsh').sort((a, b) => timestamp(b) - timestamp(a));
      setAvailable(sources);
      // Trust only an exact ID from DSH's own choices, never a title or a caller-provided source.
      const match = handoff?.sessionId && sources.find(s => s.locator === handoff.sessionId &&
        (!handoff.workspaceId || s.workspace.id === handoff.workspaceId));
      setSelected(match || null);
      setCompact(!!match);
      setUnavailable(!!handoff?.sessionId && !match);
      setScope(handoff?.workspaceId && sources.some(s => s.workspace.id === handoff.workspaceId) ? handoff.workspaceId : '');
    }).catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt, handoff?.sessionId, handoff?.workspaceId]);

  useEffect(() => {
    if (loading || compact) return;
    search.current?.focus();
  }, [loading, compact]);
  useEffect(() => {
    if (options.current) options.current.scrollTop = 0;
    setLimit(pageSize);
  }, [scope, query]);

  function choose(next) {
    if (selected?.id === next?.id) return;
    setSelected(next);
    setCustomName(null);
    setError('');
    if (next) setUnavailable(false);
  }
  function reload() {
    choose(null);
    setAvailable([]);
    setQuery('');
    setAttempt(n => n + 1);
  }
  function searchKeys(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault();
      const first = options.current?.querySelector('input[type="radio"]');
      first?.focus();
      if (event.key === 'Enter' && matches.length === 1) choose(matches[0]);
    }
  }
  const invalid = !selected || (!associate && !name.trim());
  async function submit(startNotebook = false) {
    if (busy || invalid || linked || !items) return;
    setAction(startNotebook ? 'start' : 'create');
    setError('');
    try {
      if (associate) return await associate(selected, requestId);
      const item = await request('create', { requestId, name: name.trim(), sources: [selected] });
      created({ ...item, initialView: 'note', startNotebook });
    } catch (e) { setError(e.message); setAction(''); }
  }
  const importButton = openImporter && <Button icon={Import} className="cs-link-subtle" disabled={busy}
    onClick={() => { close(); openImporter(); }}>{t('导入会话')}</Button>;

  return <Modal title={t(associate ? '关联会话' : '创建秘书')} close={() => { if (!busy) close(); }}>
    <div className="cs-link-body" inert={busy ? true : undefined}>
      {compact ? <div className="cs-link-selected">
        <MessagesSquare size={18}/><div><strong>{selected.title}</strong><small>{workspaceName(selected.workspace,t)}</small></div>
        <Button className="cs-link-subtle" onClick={() => { setCompact(false); setScope(''); choose(null); }}>{t('更换会话')}</Button>
      </div> : <>
        {!!available.length && <div className="cs-link-toolbar">
          <label className="cs-search"><Search size={15}/><input type="search" aria-label={t('搜索可关联会话')} placeholder={t('搜索会话或工作区')}
            ref={search} value={query} onKeyDown={searchKeys} onChange={e => { choose(null); setQuery(e.target.value); }}/></label>
          {workspaces.size > 1 && <WorkspacePicker workspaces={workspaces} value={scope}
            onChange={id => { choose(null); setScope(id); }}/>}
          <IconButton icon={RefreshCw} title={t('刷新可选会话')} onClick={reload}/>
        </div>}
        {unavailable && !loading && <div className="cs-link-missing" role="status">{t('未找到刚导入的会话，请刷新或重新选择。')}</div>}
        {loading ? <p className="cs-link-empty" role="status">{t('正在读取会话…')}</p>
          : available.length ? <div ref={options} role="radiogroup" className="cs-link-list" aria-label={t('DSH 主会话')}>
            {matches.slice(0, limit).map(s => <label className="cs-link-row" key={s.id} title={s.title}>
              <input type="radio" name="primary-session" value={s.id} checked={selected?.id === s.id} onChange={() => choose(s)} />
              <span><strong>{s.title}</strong><small>{workspaceName(s.workspace,t)}
                {duplicates.get(s.title).length > 1 && ' · ' + s.id.slice(-8)}
                {existing.has(s.id) && ' · '+t('已关联')}</small></span>
              <time>{date(s,t.locale)}</time>
            </label>)}
            {matches.length > limit && <Button className="cs-link-subtle" onClick={() => setLimit(n => n + pageSize)}>{t('显示更多会话')}</Button>}
            {!matches.length && <div className="cs-link-empty"><span>{t('没有匹配的会话')}</span>
              <Button className="cs-link-subtle" onClick={() => { setQuery(''); setScope(''); search.current?.focus(); }}>{t('清除筛选')}</Button></div>}
          </div> : <div className="cs-link-empty">
            <MessagesSquare size={24}/>
            {error ? <span role="alert">{t.message(error)}</span> : <><strong>{t('还没有可关联的会话')}</strong>
              <span>{t('请先将会话导入 DSH 工作区。')}</span></>}
            <Button icon={RefreshCw} className="cs-link-subtle" onClick={reload}>{t(error ? '重试' : '刷新')}</Button>
          </div>}
      </>}
      {selected && (linked ? <div className="cs-link-existing">
        <p>{t('已关联「{0}」',linked.name)}</p>
      </div> : !associate && <section className="cs-link-settings">
        <label className="cs-link-name">{t('秘书名称')}<input aria-label={t('秘书名称')} maxLength={100} value={name}
          onChange={e => setCustomName(e.target.value)} placeholder={t('填写秘书名称')}/></label>
      </section>)}
      {!!available.length && error && <div role="alert" className="cs-error">{t.message(error)}</div>}
    </div>
    <footer className="cs-modal-footer cs-link-footer">
      {selected && !linked && !associate && <p>{t('本地估算免费。确认整理后，官方 Flash 按用量计费。')}</p>}
      {!compact && importButton}
      <div>
        {linked ? <Button className="primary" onClick={() => created(linked)}>{t('打开已有秘书')}</Button>
          : selected && associate
            ? <Button className="primary" disabled={busy || !items} onClick={() => submit()}>{t(busy ? '关联中…' : '关联会话')}</Button>
          : selected ? <>
            <Button disabled={busy || invalid || !items} onClick={() => submit(false)}>{t(action === 'create' ? '创建中…' : '仅创建')}</Button>
            <Button className="primary" disabled={busy || invalid || !items} onClick={() => submit(true)}>
              {t(action === 'start' ? '创建中…' : '创建并预估费用')}
            </Button>
          </> : <Button disabled={busy} onClick={close}>{t('取消')}</Button>}
      </div>
    </footer>
  </Modal>;
}
