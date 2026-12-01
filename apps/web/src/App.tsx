import { siteFromPath, usePath } from './router';
import { SitePage } from './components/SitePage';
import { StartScreen } from './components/StartScreen';

export function App() {
  const site = siteFromPath(usePath());
  return site ? <SitePage siteId={site} /> : <StartScreen />;
}
