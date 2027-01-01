import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { useGlobalStream } from './hooks';
import { BoardPage } from './pages/board/BoardPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { TriggersPage } from './pages/TriggersPage';
import { TriggerDetailPage } from './pages/TriggerDetailPage';
import { TriggerEditorPage } from './pages/TriggerEditorPage';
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
import { WorkspacesPage } from './pages/WorkspacesPage';
import { ConversationsPage } from './pages/conversations/ConversationsPage';
import { EmptyState } from './components';
import { AppShell } from './shell/AppShell';
import { useTheme } from './shell/theme';

function LegacyAgentRedirect() {
  const { conversationId } = useParams<{ conversationId?: string }>();
  return <Navigate to={`/conversations/${conversationId ?? ''}`} replace />;
}

export default function App() {
  useGlobalStream();
  // Keep <html data-theme> in sync with the stored preference and OS scheme.
  useTheme();
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<Navigate to="/conversations" replace />} />
        <Route path="/conversations" element={<ConversationsPage />} />
        <Route path="/conversations/:conversationId" element={<ConversationsPage />} />
        <Route path="/agent" element={<Navigate to="/conversations" replace />} />
        <Route path="/agent/:conversationId" element={<LegacyAgentRedirect />} />
        <Route path="/board" element={<BoardPage />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/projects/:projectId" element={<ProjectPage />} />
        <Route path="/projects/:projectId/agents/:agentId" element={<AgentPage />} />
        <Route path="/projects/:projectId/files" element={<FilesPage />} />
        <Route path="/triggers" element={<TriggersPage />} />
        <Route path="/triggers/new" element={<TriggerEditorPage mode="new" />} />
        <Route path="/triggers/:triggerId" element={<TriggerDetailPage />} />
        <Route path="/triggers/:triggerId/edit" element={<TriggerEditorPage mode="edit" />} />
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
        <Route path="/workspaces" element={<WorkspacesPage />} />
        <Route
          path="*"
          element={
            <EmptyState title="Page not found">
              <p>The route does not exist.</p>
            </EmptyState>
          }
        />
      </Route>
    </Routes>
  );
}
