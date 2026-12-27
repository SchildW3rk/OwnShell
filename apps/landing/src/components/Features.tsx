import { Braces, Cloud, Container, Database, KeyRound, Terminal } from 'lucide-react';
import { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import * as m from '../paraglide/messages';
import { getLocale } from '../paraglide/runtime';
import terminal from '../../../../docs/public/screenshots/terminal.png';
import files from '../../../../docs/public/screenshots/sftp.png';
import docker from '../../../../docs/public/screenshots/docker.png';
import mongoDe from '../../../../docs/public/screenshots/mongo-query-de.png';
import mongoEn from '../../../../docs/public/screenshots/mongo-query-en.png';
import api from '../../../../docs/public/screenshots/api-client.png';
import vaultDe from '../../../../docs/public/screenshots/vault-de.png';
import vaultEn from '../../../../docs/public/screenshots/vault.png';

export function Features() {
  const [index, setIndex] = useState(0);
  const reduceMotion = useReducedMotion();
  const german = getLocale() === 'de';
  const features = [
    {
      icon: Terminal,
      label: 'SSH',
      image: terminal,
      title: m.feature_ssh_title(),
      description: m.feature_ssh_desc(),
      bullets: [m.feature_ssh_f1(), m.feature_ssh_f2(), m.feature_ssh_f3()],
    },
    {
      icon: Cloud,
      label: 'SFTP & S3',
      image: files,
      title: m.feature_storage_title(),
      description: m.feature_storage_desc(),
      bullets: [m.feature_storage_f1(), m.feature_storage_f2(), m.feature_storage_f3()],
    },
    {
      icon: Container,
      label: 'Docker',
      image: docker,
      title: m.feature_docker_title(),
      description: m.feature_docker_desc(),
      bullets: [m.feature_docker_f1(), m.feature_docker_f2(), m.feature_docker_f3()],
    },
    {
      icon: Database,
      label: m.feature_db_label(),
      image: german ? mongoDe : mongoEn,
      title: m.feature_db_title(),
      description: m.feature_db_desc(),
      bullets: [m.feature_db_f1(), m.feature_db_f2(), m.feature_db_f3()],
    },
    {
      icon: Braces,
      label: 'API',
      image: api,
      title: m.feature_api_title(),
      description: m.feature_api_desc(),
      bullets: [m.feature_api_f1(), m.feature_api_f2(), m.feature_api_f3()],
    },
    {
      icon: KeyRound,
      label: m.feature_vault_label(),
      image: german ? vaultDe : vaultEn,
      title: m.feature_vault_title(),
      description: m.feature_vault_desc(),
      bullets: [m.feature_vault_f1(), m.feature_vault_f2(), m.feature_vault_f3()],
    },
  ];
  const selected = features[index];

  return (
    <section id="features" className="frame chapter">
      <p className="eyebrow">{m.features_badge()}</p>
      <h2>{m.features_title()}</h2>
      <div className="switcher" role="group" aria-label={m.nav_features()}>
        {features.map(({ icon: Icon, label }, i) => (
          <button
            type="button"
            key={label}
            aria-pressed={i === index}
            aria-controls="feature-view"
            onClick={() => setIndex(i)}
          >
            <Icon size={18} />
            {label}
            {i === index && (
              <motion.span
                aria-hidden
                className="active-line"
                layoutId="feature-line"
                transition={{ duration: reduceMotion ? 0 : 0.18 }}
              />
            )}
          </button>
        ))}
      </div>
      <div id="feature-view" className="feature-view" aria-live="polite">
        <div>
          <h3>{selected.title}</h3>
          <p>{selected.description}</p>
          <ul>
            {selected.bullets.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        <a
          href={selected.image}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={m.feature_zoom()}
        >
          <img key={selected.image} loading="lazy" src={selected.image} alt={selected.title} />
        </a>
      </div>
    </section>
  );
}
