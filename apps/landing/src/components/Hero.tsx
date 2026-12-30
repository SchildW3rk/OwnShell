import { Apple, ChevronDown, Download, Github, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as m from '../paraglide/messages';
import { GITHUB_URL } from '../links';
import { WorkspaceDemo } from './WorkspaceDemo';

interface ReleaseInfo {
  version: string;
  downloads: {
    'mac-arm64': string;
    'mac-x64'?: string;
  };
}

const RELEASE_MANIFEST_URL = '/releases.json';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isReleaseDownloadUrl(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('https://release.ownshell.app/');
}

function normalizeReleaseInfo(value: unknown): ReleaseInfo | null {
  if (!isRecord(value) || typeof value.version !== 'string' || !isRecord(value.downloads)) {
    return null;
  }

  const macArm64 = value.downloads['mac-arm64'];
  const macX64 = value.downloads['mac-x64'];

  if (!isReleaseDownloadUrl(macArm64)) {
    return null;
  }

  return {
    version: value.version,
    downloads: {
      'mac-arm64': macArm64,
      ...(isReleaseDownloadUrl(macX64) ? { 'mac-x64': macX64 } : {}),
    },
  };
}

export function Hero() {
  const [beforeName, afterName] = m.hero_title_2().split('OwnShell');
  const trigger = useRef<HTMLButtonElement>(null);
  const [showMacDropdown, setShowMacDropdown] = useState(false);
  const [release, setRelease] = useState<ReleaseInfo | 'loading' | 'error'>('loading');
  const ready = typeof release === 'object';

  useEffect(() => {
    if (release !== 'loading') return;
    let mounted = true;

    fetch(RELEASE_MANIFEST_URL, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: unknown) => {
        if (mounted) setRelease(normalizeReleaseInfo(payload) ?? 'error');
      })
      .catch(() => {
        if (mounted) setRelease('error');
      });

    return () => {
      mounted = false;
    };
  }, [release]);

  return (
    <section id="download" className="hero">
      <div className="frame hero-inner">
        <div className="hero-copy">
          <p className="eyebrow">{m.hero_badge()}</p>
          <h1>
            {m.hero_title_1()}
            <br />
            {beforeName}
            <span>OwnShell</span>
            {afterName}
          </h1>
          <p className="intro">{m.hero_subtitle()}</p>
          <div className="actions">
            <div
              className="download"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setShowMacDropdown(false);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setShowMacDropdown(false);
                  trigger.current?.focus();
                }
              }}
            >
              <button
                type="button"
                className="action primary"
                aria-expanded={ready ? showMacDropdown : undefined}
                disabled={release === 'loading'}
                ref={trigger}
                onClick={() => {
                  if (release === 'error') setRelease('loading');
                  else setShowMacDropdown(!showMacDropdown);
                }}
              >
                {release === 'error' ? (
                  <>
                    <RotateCw size={18} aria-hidden />
                    {m.hero_download_retry()}
                  </>
                ) : (
                  <>
                    <Apple size={19} aria-hidden />
                    {m.hero_cta_download()}
                    <ChevronDown size={16} aria-hidden />
                  </>
                )}
              </button>
              {ready && showMacDropdown && (
                <div className="downloads">
                  <a href={release.downloads['mac-arm64']}>
                    <Download size={16} /> Apple Silicon
                  </a>
                  {release.downloads['mac-x64'] && (
                    <a href={release.downloads['mac-x64']}>
                      <Download size={16} /> Intel
                    </a>
                  )}
                </div>
              )}
            </div>
            <a className="action" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
              <Github size={18} />
              {m.nav_github()}
            </a>
          </div>
          <p className="release" role="status">
            {release === 'loading' && m.hero_download_loading()}
            {release === 'error' && m.hero_download_error()}
            {ready && (
              <>
                v{release.version} Beta · {m.hero_platform()}
                {release.downloads['mac-x64'] ? ' & Intel' : ''}
              </>
            )}
          </p>
        </div>
        <WorkspaceDemo />
      </div>
    </section>
  );
}
