import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { useGlobalStream } from './hooks';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectPage } from './pages/ProjectPage';
import { AgentPage } from './pages/AgentPage';
import { FilesPage } from './pages/FilesPage';
import { InboxPage } from './pages/InboxPage';
import { WorkflowsPage } from './pages/WorkflowsPage';
import { WorkflowEditorPage } from './pages/WorkflowEditorPage';
import { AgentsPage } from './pages/AgentsPage';
import { ContextPage } from './pages/ContextPage';
import { SkillsPage } from './pages/SkillsPage';
import { McpPage } from './pages/McpPage';
import { AgentEditorPage } from './pages/AgentEditorPage';
import { BlueprintsPage } from './pages/BlueprintsPage';
import { BlueprintEditorPage } from './pages/BlueprintEditorPage';
import { WorkersPage } from './pages/WorkersPage';
import { SettingsPage } from './pages/SettingsPage';
import { ConversationsPage } from './pages/conversations/ConversationsPage';
import { EmptyState } from './components';

const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'nav-link active' : 'nav-link');

function LegacyAgentRedirect() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  return <Navigate to={`/conversations/${conversationId ?? ''}`} replace />;
}

export default function App() {
  useGlobalStream();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!navOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navOpen]);

  const closeNav = () => setNavOpen(false);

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
        <nav id="main-nav" className={`main-nav${navOpen ? ' open' : ''}`} aria-label="Main navigation">
          <NavLink to="/conversations" className={navClass} onClick={closeNav}>
            Conversations
          </NavLink>
          <NavLink to="/projects" className={navClass} onClick={closeNav}>
            Projects
          </NavLink>
          <NavLink to="/inbox" className={navClass} onClick={closeNav}>
            Inbox
          </NavLink>
          <NavLink to="/blueprints" className={navClass} onClick={closeNav}>
            Blueprints
          </NavLink>
          <NavLink to="/workflows" className={navClass} onClick={closeNav}>
            Workflows
          </NavLink>
          <NavLink to="/agents" className={navClass} onClick={closeNav}>
            Agents
          </NavLink>
          <NavLink to="/context" className={navClass} onClick={closeNav}>
            Context
          </NavLink>
          <NavLink to="/skills" className={navClass} onClick={closeNav}>
            Skills
          </NavLink>
          <NavLink to="/mcp" className={navClass} onClick={closeNav}>
            MCP
          </NavLink>
          <NavLink to="/workers" className={navClass} onClick={closeNav}>
            Workers
          </NavLink>
          <NavLink to="/settings" className={navClass} onClick={closeNav}>
            Settings
          </NavLink>
        </nav>
        <NavLink
          to="/conversations"
          className={({ isActive }) => `topbar-ai${isActive ? ' active' : ''}`}
          aria-label="Brook Assistant"
          title="Brook Assistant"
          onClick={closeNav}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z" />
            <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" />
          </svg>
          <span>AI</span>
        </NavLink>
        <button
          type="button"
          className={`nav-toggle${navOpen ? ' active' : ''}`}
          aria-label={navOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-controls="main-nav"
          aria-expanded={navOpen}
          onClick={() => setNavOpen((current) => !current)}
        >
          <svg
            viewBox="0 0 24 24"
            width="21"
            height="21"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            {navOpen ? (
              <>
                <path d="M6 6l12 12" />
                <path d="M18 6L6 18" />
              </>
            ) : (
              <>
                <path d="M4 7h16" />
                <path d="M4 12h16" />
                <path d="M4 17h16" />
              </>
            )}
          </svg>
        </button>
      </header>
      {navOpen && (
        <button
          type="button"
          className="nav-scrim"
          aria-label="Close navigation menu"
          tabIndex={-1}
          onClick={closeNav}
        />
      )}
      <main className="content">
        <Routes>
          <Route path="/" element={<Navigate to="/conversations" replace />} />
          <Route path="/conversations" element={<ConversationsPage />} />
          <Route path="/conversations/:conversationId" element={<ConversationsPage />} />
          <Route path="/agent" element={<Navigate to="/conversations" replace />} />
          <Route path="/agent/:conversationId" element={<LegacyAgentRedirect />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:projectId" element={<ProjectPage />} />
          <Route path="/projects/:projectId/agents/:agentId" element={<AgentPage />} />
          <Route path="/projects/:projectId/files" element={<FilesPage />} />
          <Route path="/inbox" element={<InboxPage />} />
          <Route path="/blueprints" element={<BlueprintsPage />} />
          <Route path="/blueprints/:blueprintId" element={<BlueprintEditorPage />} />
          <Route path="/workflows" element={<WorkflowsPage />} />
          <Route path="/workflows/:workflowId" element={<WorkflowEditorPage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/agents/:agentId" element={<AgentEditorPage />} />
          <Route path="/context" element={<ContextPage />} />
          <Route path="/skills" element={<SkillsPage />} />
          <Route path="/mcp" element={<McpPage />} />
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
