import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useGlobalStream } from './hooks';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectPage } from './pages/ProjectPage';
import { NodePage } from './pages/NodePage';
import { FilesPage } from './pages/FilesPage';
import { InboxPage } from './pages/InboxPage';
import { WorkflowsPage } from './pages/WorkflowsPage';
import { WorkflowEditorPage } from './pages/WorkflowEditorPage';
import { NodesPage } from './pages/NodesPage';
import { SkillsPage } from './pages/SkillsPage';
import { NodeEditorPage } from './pages/NodeEditorPage';
import { BlueprintsPage } from './pages/BlueprintsPage';
import { BlueprintEditorPage } from './pages/BlueprintEditorPage';
import { WorkersPage } from './pages/WorkersPage';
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
          <NavLink to="/blueprints" className={navClass}>
            Blueprints
          </NavLink>
          <NavLink to="/workflows" className={navClass}>
            Workflows
          </NavLink>
          <NavLink to="/nodes" className={navClass}>
            Nodes
          </NavLink>
          <NavLink to="/skills" className={navClass}>
            Skills
          </NavLink>
          <NavLink to="/workers" className={navClass}>
            Workers
          </NavLink>
          <NavLink to="/settings" className={navClass}>
            Settings
          </NavLink>
        </nav>
      </header>
      <main className="content">
        <Routes>
          <Route path="/" element={<Navigate to="/projects" replace />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:projectId" element={<ProjectPage />} />
          <Route path="/projects/:projectId/nodes/:nodeId" element={<NodePage />} />
          <Route path="/projects/:projectId/files" element={<FilesPage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/blueprints" element={<BlueprintsPage />} />
          <Route path="/blueprints/:blueprintId" element={<BlueprintEditorPage />} />
          <Route path="/workflows" element={<WorkflowsPage />} />
          <Route path="/workflows/:workflowId" element={<WorkflowEditorPage />} />
          <Route path="/nodes" element={<NodesPage />} />
          <Route path="/nodes/:nodeId" element={<NodeEditorPage />} />
          <Route path="/skills" element={<SkillsPage />} />
          <Route path="/workers" element={<WorkersPage />} />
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
        <span>Brook v0.6 · Single-owner workspace</span>
      </footer>
    </div>
  );
}
