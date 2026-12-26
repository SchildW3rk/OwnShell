import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Footer } from './Footer';
import * as m from '../paraglide/messages';

interface LegalLayoutProps {
  title: string;
  children: React.ReactNode;
}

export function LegalLayout({ title, children }: LegalLayoutProps) {
  return (
    <div className="min-h-screen bg-ink">
      {/* Simple Header */}
      <header className="fixed top-0 left-0 right-0 z-50 bg-ink/80 backdrop-blur-md border-b border-line/50">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <Link to="/" className="wordmark">
            OwnShell
          </Link>
          <Link
            to="/"
            className="flex items-center gap-2 text-sm text-[#969696] hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            {m.legal_back_home()}
          </Link>
        </div>
      </header>

      {/* Content */}
      <main className="pt-24 pb-16 px-4">
        <div className="max-w-3xl mx-auto">
          <h1 className="text-3xl font-bold text-white mb-8">{title}</h1>
          <div className="prose prose-invert prose-sm max-w-none">{children}</div>
        </div>
      </main>

      <Footer />
    </div>
  );
}
