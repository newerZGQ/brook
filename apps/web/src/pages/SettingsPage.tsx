import { useProfiles, useRuntimes, useSystem } from '../hooks';
import { ErrorBanner, InfoBanner, Loading, PageHeader, relativeTime } from '../components';

export function SettingsPage() {
  const runtimes = useRuntimes();
  const profiles = useProfiles();
  const system = useSystem();
  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Deployment-layer agent runtimes and logical agent profiles. There is no user, team, role, or permission management in this version."
      />
      <InfoBanner>
        Runtime installs, worker profiles, plugins, model adapters, and credentials live in the deployment layer
        (<code>DSH_HOME</code> for DSH, <code>CODEX_HOME</code> for Codex). Project session traces and attempt
        state live inside each project under <code>progress/runtime/</code>. The settings page never displays
        credentials.
      </InfoBanner>
      <ErrorBanner message={runtimes.error ? String((runtimes.error as Error).message) : null} />
      <ErrorBanner message={profiles.error ? String((profiles.error as Error).message) : null} />

      <div className="card">
        <div className="card-head">
          <h2>Local application</h2>
          <span className="muted small">File-based configuration and paths</span>
        </div>
        {system.isLoading ? (
          <Loading label="Loading application info…" />
        ) : system.data ? (
          <dl className="kv">
            <dt>Version</dt>
            <dd>{system.data.version}</dd>
            <dt>App data</dt>
            <dd>
              <code>{system.data.appDataDir}</code>
            </dd>
            <dt>Config file</dt>
            <dd>
              <code>{system.data.configFile}</code>
            </dd>
            <dt>Templates</dt>
            <dd>
              <code>{system.data.templatesDir}</code>
            </dd>
            <dt>Node cards</dt>
            <dd>
              <code>{system.data.nodeCardsDir}</code>
            </dd>
            <dt>Projects</dt>
            <dd>
              <code>{system.data.projectsDir}</code>
            </dd>
            <dt>AI concurrency</dt>
            <dd>{system.data.aiConcurrency}</dd>
            <dt>Configured server</dt>
            <dd>
              {system.data.server.host}:{system.data.server.port}
            </dd>
          </dl>
        ) : null}
        <p className="muted small">
          Model routes and runtime bindings are deployment configuration (edit <code>config.yaml</code>; the DSH
          worker profile and credentials stay under <code>DSH_HOME</code>). This version does not edit provider
          credentials in the browser and has no account or team settings. Opening the project directory in the OS
          file manager is not part of this build; the path above is the projects root.
        </p>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Agent runtimes</h2>
          <span className="muted small">Registered adapters and health</span>
        </div>
        {runtimes.isLoading ? (
          <Loading label="Checking runtimes…" />
        ) : (runtimes.data ?? []).length === 0 ? (
          <p className="muted small">No agent runtimes are configured.</p>
        ) : (
          <div className="runtime-grid">
            {(runtimes.data ?? []).map((runtime) => (
              <div className="runtime-card" key={runtime.id}>
                <div className="project-card-head">
                  <div>
                    <div className="card-title">{runtime.displayName ?? runtime.id}</div>
                    <div className="muted small">
                      <code>{runtime.id}</code> · adapter <code>{runtime.adapter}</code>
                      {runtime.adapterVersion ? ` · v${runtime.adapterVersion}` : ''}
                      {runtime.protocolVersion ? ` · protocol ${runtime.protocolVersion}` : ''}
                    </div>
                  </div>
                  <span className={`pill ${runtime.health?.ok ? 'good' : 'bad'}`}>
                    {runtime.health?.ok ? 'Healthy' : 'Unavailable'}
                  </span>
                </div>
                {runtime.health?.details && <p className="muted small">{runtime.health.details}</p>}
                <div className="muted small">
                  {runtime.health?.checkedAt
                    ? `Checked ${relativeTime(runtime.health.checkedAt)}`
                    : 'Health has not been checked.'}
                </div>
                {runtime.capabilities && (
                  <details className="prompt-details">
                    <summary>Capabilities</summary>
                    <pre>{JSON.stringify(runtime.capabilities, null, 2)}</pre>
                  </details>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Agent profiles</h2>
          <span className="muted small">Logical ids referenced by template nodes (ai.agent)</span>
        </div>
        {profiles.isLoading ? (
          <Loading label="Loading profiles…" />
        ) : (
          <table className="io-table">
            <thead>
              <tr>
                <th>Profile id</th>
                <th>Runtime</th>
                <th>Model route</th>
              </tr>
            </thead>
            <tbody>
              {(profiles.data ?? []).map((profile) => (
                <tr key={profile.id}>
                  <td>
                    <code>{profile.id}</code>
                  </td>
                  <td>
                    <code>{profile.runtime}</code>
                  </td>
                  <td className="small">
                    {Object.keys(profile.modelRoute).length === 0
                      ? 'runtime default'
                      : Object.entries(profile.modelRoute)
                          .map(([key, value]) => `${key}=${String(value)}`)
                          .join(' · ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted small">
          Template and workflow files reference only profile ids. Deployment configuration binds each profile to a
          runtime and model; the binding is recorded in every attempt manifest so a changed binding stays auditable.
        </p>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Version scope</h2>
        </div>
        <ul className="scope-list">
          <li>Single owner, local trusted machine; there is no login or multi-user access control.</li>
          <li>No artifact versions, diffs, or rollback; overwritten content is gone.</li>
          <li>No Run layer; rework and retries are expressed by node rounds.</li>
          <li>No realtime collaboration, mentions, or external notifications.</li>
          <li>No user/team/permission management UI or API.</li>
          <li>
            Sessions and attempt traces live under each project&apos;s <code>progress/runtime/</code>. Runtime
            installation and credentials never move with a project.
          </li>
        </ul>
        <p className="muted small">
          This build exposes local HTTP on loopback only by default. Do not expose it to untrusted networks.
        </p>
      </div>
    </div>
  );
}
