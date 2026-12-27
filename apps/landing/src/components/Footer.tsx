import { Link } from 'react-router-dom';
import { MessageCircle, Download, Github } from 'lucide-react';
import * as m from '../paraglide/messages';
import { GITHUB_URL, docsUrl } from '../links';
import { getLocale } from '../paraglide/runtime';

const DISCORD_INVITE = 'https://discord.gg/Hz8M8Fq5ac';

export function Footer() {
  return (
    <footer className="ruled py-12">
      <div className="frame">
        {/* Main Footer Content */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-8 mb-12">
          {/* Brand */}
          <div className="sm:col-span-2 lg:col-span-1">
            <a className="wordmark" href="/">
              OwnShell
            </a>
            <p className="my-4 text-sm">{m.footer_tagline()}</p>
            <a
              href="https://zeile30.at/"
              className="maker"
              target="_blank"
              rel="noopener noreferrer"
            >
              by <img src="/zeile30.svg" width="70" height="15" alt="Zeile30" />
            </a>
          </div>

          {/* Product */}
          <div>
            <h2 className="text-sm font-semibold text-white mb-4">{m.footer_product()}</h2>
            <ul className="space-y-2 text-sm">
              <li>
                <a href="/#features" className="text-soft hover:text-white transition-colors">
                  {m.nav_features()}
                </a>
              </li>
              <li>
                <a href="/#security" className="text-soft hover:text-white transition-colors">
                  {m.nav_security()}
                </a>
              </li>
              <li>
                <a href="/#open-source" className="text-soft hover:text-white transition-colors">
                  {m.nav_opensource()}
                </a>
              </li>
              <li>
                <a href="/#faq" className="text-soft hover:text-white transition-colors">
                  {m.nav_faq()}
                </a>
              </li>
              <li>
                <a
                  href={docsUrl(getLocale())}
                  className="text-soft hover:text-white transition-colors"
                >
                  {m.nav_docs()}
                </a>
              </li>
              <li>
                <a
                  href="/#download"
                  className="inline-flex items-center gap-1.5 text-soft hover:text-white transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  {m.nav_download()}
                </a>
              </li>
            </ul>
          </div>

          {/* Community */}
          <div>
            <h2 className="text-sm font-semibold text-white mb-4">{m.footer_resources()}</h2>
            <ul className="space-y-2 text-sm">
              <li>
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-soft hover:text-white transition-colors"
                >
                  <Github className="w-3.5 h-3.5" />
                  {m.footer_source()}
                </a>
              </li>
              <li>
                <a
                  href={DISCORD_INVITE}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-soft hover:text-white transition-colors"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  Discord
                </a>
              </li>
            </ul>
          </div>

          {/* Legal */}
          <div>
            <h2 className="text-sm font-semibold text-white mb-4">{m.footer_legal()}</h2>
            <ul className="space-y-2 text-sm">
              <li>
                <Link to="/impressum" className="text-soft hover:text-white transition-colors">
                  {m.legal_impressum_title()}
                </Link>
              </li>
              <li>
                <Link to="/privacy" className="text-soft hover:text-white transition-colors">
                  {m.legal_privacy_title()}
                </Link>
              </li>
              <li>
                <Link to="/terms" className="text-soft hover:text-white transition-colors">
                  {m.legal_terms_title()}
                </Link>
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="pt-8 border-t border-line">
          <p className="text-sm text-soft text-center">
            &copy; {new Date().getFullYear()} {m.footer_copyright()}
          </p>
        </div>
      </div>
    </footer>
  );
}
