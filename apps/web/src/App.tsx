import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useGlobalStream } from './hooks';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectPage } from './pages/ProjectPage';
import { NodePage } from './pages/NodePage';
import { FilesPage } from './pages/FilesPage';
import { InboxPage } from './pages/InboxPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { TemplateEditorPage } from './pages/TemplateEditorPage';
import { NodeCardsPage } from './pages/NodeCardsPage';
import { NodeCardEditorPage } from './pages/NodeCardEditorPage';
import { SettingsPage } from './pages/SettingsPage';
import { EmptyState } from './components';

const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'nav-link active' : 'nav-link');

export default function App() {
  useGlobalStream();
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">◈</span>
          <div>
            <div className="brand-name">Brook</div>
            <div className="brand-sub">Long-run workflow workspace</div>
          </div>
        </div>
        <nav className="main-nav">
          <NavLink to="/projects" className={navClass}>
            Projects
          </NavLink>
          <NavLink to="/inbox" className={navClass}>
            Inbox
          </NavLink>
          <NavLink to="/templates" className={navClass}>
            Templates
          </NavLink>
          <NavLink to="/node-cards" className={navClass}>
            Node cards
          </NavLink>
          <NavLink to="/settings" className={navClass}>
            Settings
          </NavLink>
        </nav>
        <div className="topbar-note">Single-owner local workspace · no accounts</div>
      </header>
      <main className="content">
        <Routes>
          <Route path="/" element={<Navigate to="/projects" replace />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:projectId" element={<ProjectPage />} />
          <Route path="/projects/:projectId/nodes/:nodeId" element={<NodePage />} />
          <Route path="/projects/:projectId/files" element={<FilesPage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/templates" element={<TemplatesPage />} />
          <Route path="/templates/:templateId" element={<TemplateEditorPage />} />
          <Route path="/node-cards" element={<NodeCardsPage />} />
          <Route path="/node-cards/:cardId" element={<NodeCardEditorPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route
            path="*"
            element={
              <EmptyState title="Page not found">
                <p>The route does not exist.</p>
              </EmptyState>
            }
          />
        </Routes>
      </main>
      <footer className="app-footer">
        <span>
          v0.4 · Single owner · No login, participants, artifact versions, runs, or realtime collaboration
        </span>
        <span>Content is saved directly; there is no version history or rollback.</span>
      </footer>
    </div>
  );
}
