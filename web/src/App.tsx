import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppProviders } from './lib/app';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import Completion from './pages/Completion';
import Inventory from './pages/Inventory';
import Skills from './pages/Skills';
import Chains from './pages/Chains';
import Simulator from './pages/Simulator';
import Rankings from './pages/Rankings';
import Items from './pages/Items';
import Setup from './pages/Setup';
import Settings from './pages/Settings';
import { Empty } from './components/ui';
import { Link } from 'react-router-dom';

export default function App() {
  return (
    <AppProviders>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Dashboard />} />
            <Route path="completion" element={<Completion />} />
            <Route path="inventory" element={<Inventory />} />
            <Route path="skills" element={<Skills />} />
            <Route path="skills/:skill" element={<Skills />} />
            <Route path="chains" element={<Chains />} />
            <Route path="simulator" element={<Simulator />} />
            <Route path="rankings" element={<Rankings />} />
            <Route path="items" element={<Items />} />
            <Route path="setup" element={<Setup />} />
            <Route path="settings" element={<Settings />} />
            <Route
              path="*"
              element={
                <div className="page">
                  <Empty title="Page not found" action={<Link to="/" className="btn">Back to dashboard</Link>} />
                </div>
              }
            />
          </Route>
        </Routes>
      </BrowserRouter>
    </AppProviders>
  );
}
