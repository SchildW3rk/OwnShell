import { useRef, useState } from 'react';
import { Container, Database, Folder, Maximize2, Terminal, X } from 'lucide-react';
import * as m from '../paraglide/messages';
import { getLocale } from '../paraglide/runtime';

const screenshots = import.meta.glob<string>('../assets/preview/*.png', {
  eager: true,
  import: 'default',
});

export function WorkspaceDemo() {
  const dialog = useRef<HTMLDialogElement>(null);
  const enlarged = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(0);
  const [step, setStep] = useState(0);
  const views = [
    {
      icon: Terminal,
      name: 'Terminal',
      scenes: [
        { image: 'split', label: m.demo_split() },
        { image: 'git', label: 'Git' },
        { image: 'storage', label: 'df -h' },
      ],
    },
    {
      icon: Folder,
      name: m.demo_files(),
      scenes: [
        { image: 'files', label: m.demo_browse() },
        { image: 'transfer', label: m.demo_transfer() },
        { image: 'edit', label: m.demo_editor() },
      ],
    },
    {
      icon: Container,
      name: 'Docker',
      scenes: [
        { image: 'containers', label: m.demo_containers() },
        { image: 'metrics', label: m.demo_metrics() },
        { image: 'logs', label: 'Logs' },
      ],
    },
    {
      icon: Database,
      name: 'MongoDB',
      scenes: [
        { image: 'rating-0', label: m.demo_all() },
        { image: 'rating-4', label: 'rating ≥ 4' },
        { image: 'rating-5', label: 'rating ≥ 5' },
      ],
    },
  ];
  const current = views[view];
  const scene = current.scenes[step];
  const src = screenshots[`../assets/preview/${scene.image}-${getLocale()}.png`];
  const alt = `OwnShell · ${current.name} · ${scene.label}`;

  function preview(expanded: boolean) {
    function toggle() {
      if (expanded) {
        dialog.current?.close();
        return;
      }
      dialog.current?.showModal();
      // On phones, start at the workspace instead of showing only the sidebar.
      const pane = enlarged.current;
      if (pane) pane.scrollLeft = pane.scrollWidth * 0.28;
    }
    const screenshot = <img width="1200" height="820" src={src} alt={alt} fetchPriority="high" />;
    return (
      <div className="demo" role="group" aria-label={m.demo_label()}>
        <div className="demo-tabs">
          {views.map(({ icon: Icon, name }, index) => (
            <button
              type="button"
              key={name}
              aria-pressed={view === index}
              onClick={() => {
                if (index !== view) {
                  setView(index);
                  setStep(0);
                }
              }}
            >
              <Icon size={16} aria-hidden />
              {name}
            </button>
          ))}
          <button
            type="button"
            onClick={toggle}
            aria-label={expanded ? m.demo_close() : m.feature_zoom()}
          >
            {expanded ? <X size={19} /> : <Maximize2 size={17} />}
          </button>
        </div>
        {expanded ? (
          <div className="demo-screen" ref={enlarged} tabIndex={0} role="region" aria-label={alt}>
            {screenshot}
          </div>
        ) : (
          <button
            type="button"
            className="demo-screen"
            onClick={toggle}
            aria-label={m.feature_zoom()}
          >
            {screenshot}
          </button>
        )}
        <div className="demo-options" role="group" aria-label={current.name}>
          {current.scenes.map(({ image, label }, index) => (
            <button
              key={image}
              type="button"
              aria-pressed={step === index}
              onClick={() => setStep(index)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="sr-only" aria-live="polite">
          {alt}
        </span>
      </div>
    );
  }

  return (
    <div className="tour">
      {preview(false)}
      <p className="tour-caption">{m.demo_label()}</p>
      <dialog className="tour-dialog" aria-label={m.demo_label()} ref={dialog}>
        {preview(true)}
      </dialog>
    </div>
  );
}
