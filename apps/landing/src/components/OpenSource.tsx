import { Github, Scale } from 'lucide-react';
import * as m from '../paraglide/messages';
import { GITHUB_URL, LICENSE_URL } from '../links';

export function OpenSource() {
  return (
    <section id="open-source" className="ruled">
      <div className="frame chapter">
        <img className="rack" src="/stack.svg" alt="" width="920" height="680" loading="lazy" />
        <p className="eyebrow">{m.opensource_badge()}</p>
        <h2>{m.opensource_title()}</h2>
        <p className="intro">{m.opensource_subtitle()}</p>
        <div className="actions">
          <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="action primary">
            <Github size={18} />
            {m.hero_cta_github()}
          </a>
          <a href={LICENSE_URL} target="_blank" rel="noopener noreferrer" className="action">
            <Scale size={18} />
            {m.opensource_license_cta()}
          </a>
        </div>
      </div>
    </section>
  );
}
