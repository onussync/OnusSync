import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiClientError } from '../../services/api-client.ts';
import {
  fetchPlatformMobileApps,
  fetchPlatformWebApps,
  type PlatformMobileAppOverview,
  type PlatformWebAppOverview,
} from '../../services/platform-api.ts';
import { isAbortError } from '../../utils/pagination.ts';
import { formatDateTime } from '../../utils/validation.ts';

type AppsTab = 'mobile' | 'web';

export function AppsView() {
  const [activeTab, setActiveTab] = useState<AppsTab>('mobile');
  const [mobileApps, setMobileApps] = useState<PlatformMobileAppOverview[]>([]);
  const [webApps, setWebApps] = useState<PlatformWebAppOverview[]>([]);
  const [searchInput, setSearchInput] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'disabled'>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const controllerRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const loadApps = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError(null);
    try {
      const [mobileRes, webRes] = await Promise.all([
        fetchPlatformMobileApps({ signal: controller.signal }),
        fetchPlatformWebApps({ signal: controller.signal }),
      ]);
      if (controller.signal.aborted || seq !== seqRef.current) {
        return;
      }
      setMobileApps(mobileRes.mobileApps);
      setWebApps(webRes.webApps);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== seqRef.current) {
        return;
      }
      setError(
        err instanceof ApiClientError
          ? `${err.message} (${err.code})`
          : 'Failed to load registered mobile and web apps.',
      );
    } finally {
      if (!controller.signal.aborted && seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void loadApps();
    });
    return () => {
      controllerRef.current?.abort();
    };
  }, [loadApps]);

  const normalizedSearch = searchInput.trim().toLowerCase();

  const filteredMobileApps = useMemo(() => {
    return mobileApps.filter((app) => {
      if (statusFilter && app.status !== statusFilter) return false;
      if (!normalizedSearch) return true;
      return (
        app.name.toLowerCase().includes(normalizedSearch) ||
        app.businessName.toLowerCase().includes(normalizedSearch) ||
        app.publicAppId.toLowerCase().includes(normalizedSearch) ||
        app.androidPackageName.toLowerCase().includes(normalizedSearch)
      );
    });
  }, [mobileApps, statusFilter, normalizedSearch]);

  const filteredWebApps = useMemo(() => {
    return webApps.filter((app) => {
      if (statusFilter && app.status !== statusFilter) return false;
      if (!normalizedSearch) return true;
      return (
        app.name.toLowerCase().includes(normalizedSearch) ||
        app.businessName.toLowerCase().includes(normalizedSearch) ||
        app.publicAppId.toLowerCase().includes(normalizedSearch) ||
        app.assistantName.toLowerCase().includes(normalizedSearch) ||
        app.allowedOrigins.some((origin) => origin.toLowerCase().includes(normalizedSearch))
      );
    });
  }, [webApps, statusFilter, normalizedSearch]);

  return (
    <div className="sa-stack">
      <div className="sa-toolbar" style={{ justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20 }}>Mobile &amp; Web Apps</h2>
          <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 4 }}>
            Platform-wide visibility into registered Mobile SDK and Web SDK apps across tenants
          </div>
        </div>
        <button type="button" className="sa-btn" onClick={() => void loadApps()} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="sa-alert error" role="alert">
          {error}
        </div>
      )}

      <div className="sa-grid">
        <div className="sa-card">
          <div className="sa-stat-label">Registered Mobile Apps</div>
          <div className="sa-stat-value">{mobileApps.length}</div>
          <div className="sa-stat-sub">
            {mobileApps.filter((a) => a.status === 'active').length} active
          </div>
        </div>
        <div className="sa-card">
          <div className="sa-stat-label">Registered Web Apps</div>
          <div className="sa-stat-value">{webApps.length}</div>
          <div className="sa-stat-sub">
            {webApps.filter((a) => a.status === 'active').length} active
          </div>
        </div>
      </div>

      <div className="sa-card">
        <div className="sa-toolbar" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
          <div className="sa-row-actions" role="tablist" aria-label="App channel tabs">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'mobile'}
              className={`sa-btn ${activeTab === 'mobile' ? 'primary' : ''}`}
              onClick={() => setActiveTab('mobile')}
            >
              Mobile Apps ({filteredMobileApps.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'web'}
              className={`sa-btn ${activeTab === 'web' ? 'primary' : ''}`}
              onClick={() => setActiveTab('web')}
            >
              Web Apps ({filteredWebApps.length})
            </button>
          </div>

          <div className="sa-row-actions">
            <input
              type="search"
              className="sa-input"
              style={{ minWidth: 220 }}
              aria-label="Search apps"
              placeholder="Search app, tenant, ID, origin..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            <select
              className="sa-select"
              style={{ width: 150 }}
              aria-label="Filter by app status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as '' | 'active' | 'disabled')}
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </select>
            {(searchInput || statusFilter) && (
              <button
                type="button"
                className="sa-btn"
                onClick={() => {
                  setSearchInput('');
                  setStatusFilter('');
                }}
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {activeTab === 'mobile' ? (
          <div className="sa-table-wrap">
            <table className="sa-table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>App</th>
                  <th>Public App ID</th>
                  <th>Android Package</th>
                  <th>UI Mode / Theme</th>
                  <th>Language</th>
                  <th>Handoff</th>
                  <th>Status</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={9} style={{ color: 'var(--color-text-muted)' }}>
                      Loading mobile apps...
                    </td>
                  </tr>
                )}
                {!loading && filteredMobileApps.length === 0 && (
                  <tr>
                    <td colSpan={9} style={{ color: 'var(--color-text-muted)' }}>
                      No matching mobile apps found.
                    </td>
                  </tr>
                )}
                {!loading &&
                  filteredMobileApps.map((app) => (
                    <tr key={app.id}>
                      <td>{app.businessName}</td>
                      <td>
                        <strong>{app.name}</strong>
                        <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                          {app.config.ui?.headerTitle ?? 'Support Chat'}
                        </div>
                      </td>
                      <td className="sa-mono">{app.publicAppId}</td>
                      <td className="sa-mono">{app.androidPackageName}</td>
                      <td>
                        {app.config.ui?.mode ?? 'prebuilt'} / {app.config.ui?.theme ?? 'light'}
                      </td>
                      <td>{app.config.ui?.language ?? 'en'}</td>
                      <td>{app.config.ui?.showHandoff !== false ? 'Shown' : 'Hidden'}</td>
                      <td>
                        <span className={`sa-badge ${app.status}`}>{app.status}</span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(app.updatedAt)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="sa-table-wrap">
            <table className="sa-table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>App</th>
                  <th>Public App ID</th>
                  <th>Assistant</th>
                  <th>Allowed Origins</th>
                  <th>UI Mode / Theme</th>
                  <th>Status</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={8} style={{ color: 'var(--color-text-muted)' }}>
                      Loading web apps...
                    </td>
                  </tr>
                )}
                {!loading && filteredWebApps.length === 0 && (
                  <tr>
                    <td colSpan={8} style={{ color: 'var(--color-text-muted)' }}>
                      No matching web apps found.
                    </td>
                  </tr>
                )}
                {!loading &&
                  filteredWebApps.map((app) => (
                    <tr key={app.id}>
                      <td>{app.businessName}</td>
                      <td>
                        <strong>{app.name}</strong>
                        <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                          {app.config.ui?.headerTitle ?? 'Support Chat'}
                        </div>
                      </td>
                      <td className="sa-mono">{app.publicAppId}</td>
                      <td>{app.assistantName}</td>
                      <td>
                        {app.allowedOrigins.length === 0 ? (
                          <span style={{ color: 'var(--color-text-muted)' }}>None</span>
                        ) : (
                          <div className="sa-mono" style={{ fontSize: 12 }}>
                            {app.allowedOrigins.join(', ')}
                          </div>
                        )}
                      </td>
                      <td>
                        {app.config.ui?.mode ?? 'prebuilt'} / {app.config.ui?.theme ?? 'light'}
                      </td>
                      <td>
                        <span className={`sa-badge ${app.status}`}>{app.status}</span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(app.updatedAt)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
