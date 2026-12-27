import { Github, Globe, Menu, X } from 'lucide-react';
import { useRef, useState } from 'react';
import * as m from '../paraglide/messages';
import { getLocale, setLocale } from '../paraglide/runtime';
import { GITHUB_URL, docsUrl } from '../links';

export function Header() {
  const locale = getLocale();
  const menuButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <header
      className="masthead"
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          setOpen(false);
          menuButton.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <div className="frame bar">
        <a href="/" className="wordmark">
          OwnShell
        </a>
        <a className="maker" href="https://zeile30.at/" target="_blank" rel="noopener noreferrer">
          by <img src="/zeile30.svg" width="70" height="15" alt="Zeile30" />
        </a>
        <div className="bar-tools">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={m.nav_github()}
          >
            <Github size={19} />
          </a>
          <button
            type="button"
            onClick={() => setLocale(locale === 'de' ? 'en' : 'de')}
            title={m.nav_language()}
            aria-label={m.nav_language()}
          >
            <Globe size={16} />
            {locale.toUpperCase()}
          </button>
          <button
            ref={menuButton}
            className="menu-toggle"
            type="button"
            aria-controls="navigation"
            aria-expanded={open}
            aria-label={m.nav_menu()}
            onClick={() => setOpen(!open)}
          >
            {open ? <X size={21} /> : <Menu size={21} />}
          </button>
        </div>
        <nav id="navigation" data-open={open} onClick={() => setOpen(false)}>
          <a href="#features">{m.nav_features()}</a>
          <a href="#iphone">iPhone</a>
          <a href="#security">{m.nav_security()}</a>
          <a href="#open-source">{m.nav_opensource()}</a>
          <a href="#faq">{m.nav_faq()}</a>
          <a href={docsUrl(locale)}>{m.nav_docs()}</a>
        </nav>
      </div>
    </header>
  );
}
