import { useEffect, useRef, type ReactNode } from 'react';

const focusable = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]';

/**
 * A modal sheet. Focus moves into it when it opens, Tab stays inside it, and it goes back to where it
 * was when the sheet closes. Escape calls onClose when the sheet can be closed.
 */
export function Dialog({
  label,
  className,
  onClose,
  children,
}: {
  label: string;
  className?: string;
  onClose?: () => void;
  children: ReactNode;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = sheet.current;
    if (panel && !panel.contains(document.activeElement)) {
      panel.focus();
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && close.current) {
        event.preventDefault();
        close.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) {
        return;
      }
      const items = [...panel.querySelectorAll<HTMLElement>(focusable)];
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    // Everything behind the sheet is out of reach of the keyboard, the pointer and screen readers.
    const overlay = panel?.parentElement;
    const behind = overlay?.parentElement
      ? [...overlay.parentElement.children].filter(
          (node): node is HTMLElement =>
            node instanceof HTMLElement && node !== overlay && !node.classList.contains('overlay') && !node.inert,
        )
      : [];
    for (const node of behind) {
      node.inert = true;
      node.setAttribute('aria-hidden', 'true');
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      for (const node of behind) {
        node.inert = false;
        node.removeAttribute('aria-hidden');
      }
      previous?.focus();
    };
  }, []);

  return (
    <div className="overlay">
      <div
        className={className ? `sheet ${className}` : 'sheet'}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        ref={sheet}
      >
        {children}
      </div>
    </div>
  );
}
