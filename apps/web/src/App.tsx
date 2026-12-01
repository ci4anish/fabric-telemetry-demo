import { lazy, Suspense } from 'react';
import { siteFromPath, usePath } from './router';
import { SitePage } from './components/SitePage';
import { StartScreen } from './components/StartScreen';

/** The motion storyboard exists in development builds only (plan 10.1); production never loads it. */
const Storyboard = import.meta.env.DEV ? lazy(() => import('./dev/Storyboard')) : null;

export function App() {
  const path = usePath();
  if (Storyboard && path.startsWith('/dev/storyboard')) {
    return (
      <Suspense fallback={null}>
        <Storyboard />
      </Suspense>
    );
  }
  const site = siteFromPath(path);
  return site ? <SitePage siteId={site} /> : <StartScreen />;
}
