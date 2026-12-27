import { LightTrail } from '../components/LightTrail';
import { Header } from '../components/Header';
import { Hero } from '../components/Hero';
import { Features } from '../components/Features';
import { IPhone } from '../components/IPhone';
import { Security } from '../components/Security';
import { OpenSource } from '../components/OpenSource';
import { Faq } from '../components/Faq';
import { Footer } from '../components/Footer';

export function Home() {
  return (
    <div className="landing">
      <Header />
      <main>
        <Hero />
        <LightTrail />
        <Features />
        <IPhone />
        <Security />
        <OpenSource />
        <Faq />
      </main>
      <Footer />
    </div>
  );
}
