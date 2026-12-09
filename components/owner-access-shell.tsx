import Link from "next/link";
import type { ReactNode } from "react";

export function OwnerAccessShell({
  eyebrow, title, description, children, home = false, context,
}: {
  eyebrow: string;
  title: string;
  description: string;
  children: ReactNode;
  home?: boolean;
  context?: ReactNode;
}) {
  return (
    <div className="access-shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="access-masthead">
        <Link className="wordmark" href="/" aria-label="Pandora Memory home">
          <span className="wordmark-symbol" aria-hidden="true">p.</span>
          <span><strong>Pandora</strong><span className="wordmark-caption">Memory</span></span>
        </Link>
        {!home && <Link className="back-link" href="/"><span aria-hidden="true">←</span> Back to Memory</Link>}
        {home && <span className="masthead-caption">Project context. Preserved.</span>}
      </header>
      <main id="main-content" className="access-layout" tabIndex={-1}>
        <div className="access-introduction">
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          <p className="access-description">{description}</p>
          {context && <div className="access-context">{context}</div>}
        </div>
        <div className="access-panel">{children}</div>
      </main>
      <footer className="access-footer"><span>Pandora Memory</span><span>Access stays within the permissions you approve.</span></footer>
    </div>
  );
}
