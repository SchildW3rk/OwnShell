import { ArrowUpRight } from 'lucide-react';
import { useState } from 'react';
import { APP_STORE_URL } from '../links';
import * as m from '../paraglide/messages';
import { getLocale } from '../paraglide/runtime';
import dashboard from '../assets/iphone/Dashboard.webp';
import docker from '../assets/iphone/Docker.webp';
import postgres from '../assets/iphone/PostgreSQL.webp';
import mysql from '../assets/iphone/MySQL.webp';
import './iphone.css';

export function IPhone() {
  const [index, setIndex] = useState(0);
  const screens = [
    {
      label: m.iphone_server(),
      image: dashboard,
      alt: m.iphone_server_alt(),
      text: m.iphone_server_text(),
    },
    { label: 'Docker', image: docker, alt: m.iphone_docker_alt(), text: m.iphone_docker_text() },
    {
      label: 'SQL',
      image: getLocale() === 'de' ? postgres : mysql,
      alt: m.iphone_sql_alt(),
      text: m.iphone_sql_text(),
    },
  ];
  const active = screens[index];
  const next = index === 0 ? 2 : index - 1;

  return (
    <section id="iphone" aria-labelledby="iphone-title">
      <div className="frame chapter phone-layout">
        <div>
          <p className="eyebrow">{m.iphone_availability()}</p>
          <h2 id="iphone-title">{m.iphone_title()}</h2>
          <p className="intro">{m.iphone_intro()}</p>
          <div className="actions">
            <a className="action primary" href={APP_STORE_URL}>
              {m.iphone_download()}
              <ArrowUpRight size={18} aria-hidden />
            </a>
          </div>
          <div className="phone-picker" role="group" aria-label={m.iphone_preview()}>
            {screens.map(({ label }, i) => (
              <button
                type="button"
                key={label}
                aria-pressed={i === index}
                aria-controls="phone-preview phone-caption"
                onClick={() => setIndex(i)}
              >
                <span aria-hidden>0{i + 1}</span> {label}
              </button>
            ))}
          </div>
          <p id="phone-caption" aria-live="polite">
            {active.text}
          </p>
        </div>
        <div id="phone-preview">
          <button
            type="button"
            className="handset rear"
            onClick={() => setIndex(next)}
            aria-label={screens[next].label}
          >
            <img loading="lazy" src={screens[next].image} alt="" />
          </button>
          <a
            className="handset front"
            href={active.image}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={active.alt + ' · ' + m.feature_zoom()}
          >
            <img key={active.image} loading="lazy" src={active.image} alt={active.alt} />
          </a>
        </div>
      </div>
    </section>
  );
}
