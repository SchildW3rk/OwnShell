import { ChevronDown } from 'lucide-react';
import * as m from '../paraglide/messages';

export function Faq() {
  const items = [
    { q: m.faq_free_q(), a: m.faq_free_a() },
    { q: m.faq_source_q(), a: m.faq_source_a() },
    { q: m.faq_account_q(), a: m.faq_account_a() },
    { q: m.faq_data_q(), a: m.faq_data_a() },
  ];

  return (
    <section id="faq" className="frame chapter split">
      <div>
        <p className="eyebrow">{m.faq_badge()}</p>
        <h2>{m.faq_title()}</h2>
      </div>
      <div>
        {items.map(({ q, a }) => (
          <details key={q}>
            <summary>
              {q}
              <ChevronDown size={18} aria-hidden />
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
