import { useText } from './locale.mjs';
import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export function IconButton({ icon: Icon, title, onClick, disabled, active, tooltip = false }) {
  return <button type="button" className={`cs-icon ${active ? 'active' : ''}`} title={tooltip ? undefined : title} data-tooltip={tooltip || undefined} aria-label={title} aria-pressed={active} onClick={onClick} disabled={disabled}><Icon size={17}/></button>;
}
export function Button({ icon: Icon, children, ...props }) {
  return <button type="button" {...props} className={`cs-button ${props.className ?? ''}`}>{Icon && <Icon size={15}/>}<span>{children}</span></button>;
}
export function Modal({ title, status, close, children, wide = false }) {
  const t=useText();
  const ref = useRef(null), closeRef = useRef(close); closeRef.current = close;
  useEffect(() => {
    const previous = document.activeElement;
    const dialog = ref.current;
    const focusable = () => [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea, select:not([disabled]), [tabindex="0"]')].filter(node => node.getClientRects().length);
    (dialog.querySelector('[autofocus]') ?? focusable()[0])?.focus();
    const keydown = event => {
      if (event.key === 'Escape') { event.stopPropagation(); closeRef.current(); }
      if (event.key === 'Tab') {
        const list = focusable(), first = list[0], last = list.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    dialog.addEventListener('keydown', keydown);
    return () => { dialog.removeEventListener('keydown', keydown); previous?.focus(); };
  }, []);
  return <div className="cs-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <section ref={ref} className={`cs-modal ${wide ? 'cs-modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
      <header><h2>{title}</h2>{status}<IconButton icon={X} title={t('关闭')} onClick={close}/></header>
      {children}
    </section>
  </div>;
}
