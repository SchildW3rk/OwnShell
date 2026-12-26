import { Lock, HardDrive, WifiOff, Github } from 'lucide-react';
import * as m from '../paraglide/messages';

export function Security() {
  const securityFeatures = [
    {
      icon: Lock,
      title: m.security_encryption_title(),
      description: m.security_encryption_desc(),
    },
    {
      icon: HardDrive,
      title: m.security_local_title(),
      description: m.security_local_desc(),
    },
    {
      icon: Github,
      title: m.security_opensource_title(),
      description: m.security_opensource_desc(),
    },
    {
      icon: WifiOff,
      title: m.security_nocall_title(),
      description: m.security_nocall_desc(),
    },
  ];

  return (
    <section id="security" className="ruled">
      <div className="frame chapter split">
        <div>
          <p className="eyebrow">{m.security_badge()}</p>
          <h2>{m.security_title()}</h2>
          <p className="intro">{m.security_subtitle()}</p>
        </div>
        <div className="principles">
          {securityFeatures.map(({ icon: Icon, title, description }) => (
            <div key={title}>
              <Icon size={20} aria-hidden />
              <div>
                <h3>{title}</h3>
                <p>{description}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
