import { useState } from 'react';
import { Container, Database, Folder, Terminal } from 'lucide-react';
import * as m from '../paraglide/messages';

const files = [
  {
    name: 'compose.yaml',
    text: 'services:\n  web:\n    image: caddy:2\n  api:\n    image: studio/api:1.8\n  db:\n    image: mongo:8',
  },
  { name: 'Caddyfile', text: 'studio.example {\n  reverse_proxy api:3000\n  encode gzip\n}' },
  {
    name: 'deploy.sh',
    text: '#!/bin/sh\nset -eu\n\ncd /srv/studio\ndocker compose pull\ndocker compose up -d',
  },
];
const services = [
  { name: 'web', image: 'caddy:2', logs: ['GET / 200', 'GET /app.js 200', 'GET /api/drinks 200'] },
  {
    name: 'api',
    image: 'studio/api:1.8',
    logs: ['Listening on :3000', 'MongoDB connected', 'GET /api/drinks 200  8ms'],
  },
  {
    name: 'db',
    image: 'mongo:8',
    logs: ['Starting MongoDB', 'Waiting for connections', 'Connection accepted'],
  },
];
const drinks = [
  { name: 'Cold Brew', rating: 5 },
  { name: 'Espresso', rating: 4 },
  { name: 'Matcha', rating: 3 },
  { name: 'Oolong', rating: 5 },
];
const thresholds = [0, 4, 5];
const commands = ['docker compose ps', 'df -h', 'ls -1'];

function Shell({ command }: { command: string }) {
  return (
    <>
      <p>
        <b>deploy@studio-01</b> <span>/srv/studio</span> $ <code>{command}</code>
      </p>
      {command === 'docker compose ps' && (
        <table>
          <thead>
            <tr>
              <th>SERVICE</th>
              <th>IMAGE</th>
              <th>STATUS</th>
            </tr>
          </thead>
          <tbody>
            {services.map((service) => (
              <tr key={service.name}>
                <td>{service.name}</td>
                <td>{service.image}</td>
                <td className="running">Up 3h</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {command === 'df -h' && (
        <pre>
          {
            'Filesystem  Size  Used  Avail\n/dev/vda1    80G   28G    52G\n/dev/vdb1   100G   19G    81G'
          }
        </pre>
      )}
      {command === 'ls -1' && (
        <pre>
          {files
            .map((file) => file.name)
            .sort()
            .join('\n')}
        </pre>
      )}
      <p>
        <b>deploy@studio-01</b> <span>/srv/studio</span> $ <i aria-hidden />
      </p>
    </>
  );
}

export function WorkspaceDemo() {
  const [view, setView] = useState(0);
  const [choice, setChoice] = useState(0);
  const tabs = [
    {
      id: 'terminal',
      icon: Terminal,
      name: 'Terminal',
      action: m.demo_commands(),
      options: commands,
    },
    {
      id: 'files',
      icon: Folder,
      name: m.demo_files(),
      action: m.demo_open(),
      options: files.map((file) => file.name),
    },
    {
      id: 'docker',
      icon: Container,
      name: 'Docker',
      action: m.demo_logs(),
      options: services.map((service) => service.name),
    },
    {
      id: 'mongo',
      icon: Database,
      name: 'MongoDB',
      action: m.demo_filter(),
      options: thresholds.map((n) => (n ? `rating ≥ ${n}` : m.demo_all())),
    },
  ];
  const current = tabs[view];
  const rating = thresholds[choice];
  return (
    <div className="demo" role="group" aria-label={m.demo_label()}>
      <div className="demo-title">
        <span aria-hidden className="lights" />
        <strong>OwnShell</strong>
        <span>{m.demo_data()}</span>
      </div>
      <div className="demo-tabs" role="group" aria-label={m.demo_label()}>
        {tabs.map(({ id, icon: Icon, name }, index) => (
          <button
            type="button"
            key={id}
            aria-pressed={view === index}
            aria-controls="demo-output"
            onClick={() => {
              if (view !== index) {
                setView(index);
                setChoice(0);
              }
            }}
          >
            <Icon size={16} aria-hidden />
            {name}
          </button>
        ))}
      </div>
      <div className="demo-output" id="demo-output" aria-live="polite" aria-atomic="true">
        {current.id === 'terminal' && <Shell command={commands[choice]} />}
        {current.id === 'files' && (
          <>
            <p>
              <b>/srv/studio/</b>
              {files[choice].name}
            </p>
            <pre>{files[choice].text}</pre>
          </>
        )}
        {current.id === 'docker' && (
          <>
            <p>
              <b>studio-{services[choice].name}-1</b> · {services[choice].image}
            </p>
            <p className="running">Up 3h</p>
            {services[choice].logs.map((line, i) => (
              <p key={line}>
                <span>12:04:0{i}</span> {line}
              </p>
            ))}
          </>
        )}
        {current.id === 'mongo' && (
          <>
            <p>
              db.<b>drinks</b>.find(<span>{rating ? `{ rating: { $gte: ${rating} } }` : '{}'}</span>
              )
            </p>
            <table>
              <thead>
                <tr>
                  <th>name</th>
                  <th>rating</th>
                </tr>
              </thead>
              <tbody>
                {drinks
                  .filter((drink) => drink.rating >= rating)
                  .map((drink) => (
                    <tr key={drink.name}>
                      <td>{drink.name}</td>
                      <td>
                        <b>{drink.rating}</b>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </>
        )}
      </div>
      <div className="demo-options" role="group" aria-label={current.action}>
        <p>{current.action}</p>
        {current.options.map((label, index) => (
          <button
            type="button"
            key={label}
            aria-pressed={choice === index}
            aria-controls="demo-output"
            onClick={() => setChoice(index)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
