import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  NotificationChannelConfig,
  NotificationChannelField,
  NotificationChannelView,
  NotificationDeliveryView,
  NotificationProviderView,
  NotificationSettingsUpdate,
  NotificationSettingsView,
  NotificationTestResult,
} from '@brook/contracts';
import { errorMessage } from './api';
import { ErrorBanner, Field, InfoBanner, Loading, relativeTime } from './components';
import {
  useNotificationDeliveries,
  useNotificationSettings,
  useTestNotification,
  useUpdateNotificationSettings,
} from './hooks';

const DELIVERY_LIMIT = 50;

interface NotificationDraft {
  enabled: boolean;
  publicBaseUrl: string;
  channels: NotificationChannelConfig[];
}

function draftFromSettings(settings: NotificationSettingsView): NotificationDraft {
  return {
    enabled: settings.enabled,
    publicBaseUrl: settings.publicBaseUrl,
    channels: settings.channels.map((channel) => ({
      id: channel.id,
      kind: channel.kind,
      enabled: channel.enabled,
      config: { ...channel.config },
      credentials: { ...channel.credentials },
    })),
  };
}

function fieldText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return '';
}

function deliveryStatusLabel(status: NotificationDeliveryView['status']): string {
  switch (status) {
    case 'pending':
      return '待投递';
    case 'sending':
      return '发送中';
    case 'sent':
      return '成功';
    case 'failed':
      return '失败';
    case 'skipped':
      return '已跳过';
    case 'resolved':
      return '已解决';
    default:
      return status;
  }
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: NotificationChannelField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  if (field.type === 'boolean') {
    // `Field` renders a <label>; nesting another <label> would duplicate the
    // field name and make the checkbox ambiguous for assistive tech.
    return (
      <div className="field">
        <label className="checkbox">
          <input
            type="checkbox"
            checked={Boolean(value)}
            onChange={(event) => onChange(event.target.checked)}
          />
          <span>{field.label}</span>
        </label>
        {field.help && <span className="field-hint">{field.help}</span>}
      </div>
    );
  }
  return (
    <Field label={field.label} hint={field.help}>
      <input
        type={field.type === 'password' ? 'password' : field.type === 'number' ? 'number' : 'text'}
        autoComplete={field.type === 'password' ? 'new-password' : undefined}
        spellCheck={false}
        value={fieldText(value)}
        placeholder={field.placeholder}
        onChange={(event) => {
          const raw = event.target.value;
          if (field.type === 'number') {
            onChange(raw.trim() === '' ? undefined : Number(raw));
          } else {
            onChange(raw);
          }
        }}
      />
    </Field>
  );
}

function channelProblems(
  settings: NotificationSettingsView,
  channel: NotificationChannelConfig,
): string[] {
  return settings.channels.find((entry) => entry.id === channel.id)?.problems ?? [];
}

function providerFor(
  providers: NotificationProviderView[],
  kind: string,
): NotificationProviderView | undefined {
  return providers.find((provider) => provider.kind === kind);
}

export function NotificationsCard() {
  const queryClient = useQueryClient();
  const settingsQuery = useNotificationSettings();
  const deliveriesQuery = useNotificationDeliveries(DELIVERY_LIMIT);
  const updateSettings = useUpdateNotificationSettings();
  const testNotification = useTestNotification();

  const [draft, setDraft] = useState<NotificationDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, NotificationTestResult>>({});
  const [addKind, setAddKind] = useState('');

  const settings = settingsQuery.data;

  useEffect(() => {
    if (!draft && settings) {
      setDraft(draftFromSettings(settings));
      setAddKind(settings.providers[0]?.kind ?? '');
    }
  }, [draft, settings]);

  useEffect(() => {
    if (!saveError && updateSettings.error) setError(errorMessage(updateSettings.error));
  }, [saveError, updateSettings.error]);

  const reload = async () => {
    const result = await settingsQuery.refetch();
    if (result.data) {
      setDraft(draftFromSettings(result.data));
      setError(null);
      setFeedback(null);
    }
  };

  const updateChannel = (
    index: number,
    patch: Partial<NotificationChannelConfig>,
  ): void => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            channels: prev.channels.map((channel, i) =>
              i === index ? { ...channel, ...patch } : channel,
            ),
          }
        : prev,
    );
    setFeedback(null);
  };

  const setChannelValue = (
    index: number,
    section: 'config' | 'credentials',
    key: string,
    value: unknown,
  ): void => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        channels: prev.channels.map((channel, i) => {
          if (i !== index) return channel;
          const next = { ...channel[section] } as Record<string, unknown>;
          if (value === undefined) {
            delete next[key];
          } else {
            next[key] = value;
          }
          return { ...channel, [section]: next } as NotificationChannelConfig;
        }),
      };
    });
    setFeedback(null);
  };

  const addChannel = (): void => {
    if (!draft || !settings) return;
    const provider = providerFor(settings.providers, addKind) ?? settings.providers[0];
    if (!provider) return;
    let n = draft.channels.length + 1;
    let id = `${provider.kind}-${n}`;
    const taken = new Set(draft.channels.map((channel) => channel.id));
    while (taken.has(id)) {
      n += 1;
      id = `${provider.kind}-${n}`;
    }
    setDraft({
      ...draft,
      channels: [
        ...draft.channels,
        { id, kind: provider.kind, enabled: false, config: {}, credentials: {} },
      ],
    });
    setFeedback(null);
  };

  const onSave = (): void => {
    if (!draft) return;
    setError(null);
    setSaveError(null);
    setFeedback(null);
    const update: NotificationSettingsUpdate = {
      enabled: draft.enabled,
      publicBaseUrl: draft.publicBaseUrl,
      channels: draft.channels,
    };
    updateSettings.mutate(update, {
      onSuccess: (saved) => {
        setDraft(draftFromSettings(saved));
        setSaveError(null);
        setFeedback('通知设置已保存，立即生效。');
        void queryClient.invalidateQueries({ queryKey: ['notification-settings'] });
      },
      onError: (err) => {
        setSaveError('failed');
        setError(errorMessage(err));
      },
    });
  };

  const onTest = (channelId: string): void => {
    setError(null);
    testNotification.mutate(channelId, {
      onSuccess: (result) => {
        setTestResults((prev) => ({ ...prev, [channelId]: result }));
      },
      onError: (err) => {
        setError(errorMessage(err));
      },
    });
  };

  const statusPill = !settings
    ? null
    : !settings.enabled
      ? { label: '已关闭', tone: 'muted' }
      : settings.active
        ? { label: '已启用', tone: 'good' }
        : { label: '未配置可用通道', tone: 'warn' };

  return (
    <div className="card">
      <div className="card-head">
        <h2>Notifications</h2>
        {statusPill && <span className={`pill ${statusPill.tone}`}>{statusPill.label}</span>}
      </div>
      <p className="muted small">
        External notifications are off by default. Enable notifications and at least one channel to
        send one-way alerts with an optional deep link back to Brook. Actions always happen in
        Brook; credentials are stored only in the channel credentials and are shown masked.
      </p>

      {settingsQuery.isLoading ? (
        <Loading label="Loading notification settings…" />
      ) : settingsQuery.error ? (
        <ErrorBanner message={errorMessage(settingsQuery.error)} />
      ) : settings && draft ? (
        <>
          {settings.problems.length > 0 && (
            <ErrorBanner message={`Notifications config problems: ${settings.problems.join('；')}`} />
          )}
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
          {feedback && <InfoBanner>{feedback}</InfoBanner>}

          {!settings.enabled && (
            <p className="muted small">
              通知当前未启用：保存并打开总开关后才会发送。
            </p>
          )}

          <label className="checkbox">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => {
                setDraft({ ...draft, enabled: event.target.checked });
                setFeedback(null);
              }}
            />
            <span>Enable notifications</span>
          </label>

          <Field
            label="publicBaseUrl"
            hint="未配置 publicBaseUrl 时通知中不含深链；通知仍会发送。"
          >
            <input
              type="text"
              spellCheck={false}
              value={draft.publicBaseUrl}
              placeholder="https://brook.example.com"
              onChange={(event) => {
                setDraft({ ...draft, publicBaseUrl: event.target.value });
                setFeedback(null);
              }}
            />
          </Field>

          <h3>Channels</h3>
          {draft.channels.length === 0 && (
            <p className="muted small">暂无通道。添加一个通道并填写配置后保存。</p>
          )}
          {draft.channels.map((channel, index) => {
            const provider = providerFor(settings.providers, channel.kind);
            const view: NotificationChannelView | undefined = settings.channels[index];
            const problems =
              view && view.id === channel.id ? view.problems : channelProblems(settings, channel);
            const result = testResults[channel.id];
            return (
              <div className="card" key={`${channel.id}-${index}`}>
                <div className="card-head">
                  <div>
                    <div className="card-title">
                      {provider?.displayName ?? channel.kind}{' '}
                      <code>{channel.id}</code>
                    </div>
                    <div className="muted small">kind: {channel.kind}</div>
                  </div>
                  <span className={`pill ${channel.enabled ? 'good' : 'muted'}`}>
                    {channel.enabled ? '已启用' : '已停用'}
                  </span>
                </div>

                <Field label="通道 id">
                  <input
                    type="text"
                    spellCheck={false}
                    value={channel.id}
                    onChange={(event) => updateChannel(index, { id: event.target.value })}
                  />
                </Field>

                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={channel.enabled}
                    onChange={(event) =>
                      updateChannel(index, { enabled: event.target.checked })
                    }
                  />
                  <span>启用此通道</span>
                </label>

                {(provider?.configFields ?? []).map((field) => (
                  <FieldInput
                    key={field.key}
                    field={field}
                    value={channel.config[field.key]}
                    onChange={(value) => setChannelValue(index, 'config', field.key, value)}
                  />
                ))}

                {(provider?.credentialFields ?? []).map((field) => (
                  <FieldInput
                    key={field.key}
                    field={{ ...field, help: field.help ?? '已保存的值以掩码显示；不修改则保持原值。' }}
                    value={channel.credentials[field.key]}
                    onChange={(value) =>
                      setChannelValue(index, 'credentials', field.key, String(value ?? ''))
                    }
                  />
                ))}

                {problems.length > 0 && (
                  <p className="field-error">{problems.join('；')}</p>
                )}

                <div className="button-row">
                  <button
                    type="button"
                    className="button"
                    disabled={testNotification.isPending}
                    onClick={() => onTest(channel.id)}
                  >
                    {testNotification.isPending ? '发送中…' : '发送测试通知'}
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        channels: draft.channels.filter((_, i) => i !== index),
                      })
                    }
                  >
                    删除通道
                  </button>
                </div>

                {result && (
                  <p className={result.ok ? 'muted small' : 'field-error'}>
                    {result.ok
                      ? `测试通知已发送 · ${relativeTime(result.at)}`
                      : `测试失败（${result.errorClass ?? 'unknown'}）· ${result.message ?? '未知原因'}${
                          result.errorClass === 'fatal_config'
                            ? ' · 检查授权码（不是 QQ 密码）'
                            : ''
                        }`}
                  </p>
                )}
              </div>
            );
          })}

          <div className="button-row">
            {settings.providers.length > 0 ? (
              <>
                <select
                  value={addKind}
                  onChange={(event) => setAddKind(event.target.value)}
                  aria-label="Channel kind"
                >
                  {settings.providers.map((provider) => (
                    <option key={provider.kind} value={provider.kind}>
                      {provider.displayName} ({provider.kind})
                    </option>
                  ))}
                </select>
                <button type="button" className="button" onClick={addChannel}>
                  添加通道
                </button>
              </>
            ) : (
              <p className="muted small">没有可用的通知通道类型。</p>
            )}
          </div>

          <div className="button-row settings-actions">
            <button
              type="button"
              className="button primary"
              disabled={updateSettings.isPending}
              onClick={onSave}
            >
              {updateSettings.isPending ? 'Saving…' : 'Save notifications'}
            </button>
            <button
              type="button"
              className="button"
              disabled={updateSettings.isPending || settingsQuery.isFetching}
              onClick={() => void reload()}
            >
              {settingsQuery.isFetching ? 'Loading…' : 'Discard changes'}
            </button>
          </div>
        </>
      ) : null}

      <h3>最近投递</h3>
      {deliveriesQuery.isLoading ? (
        <Loading label="Loading deliveries…" />
      ) : deliveriesQuery.error ? (
        <ErrorBanner message={errorMessage(deliveriesQuery.error)} />
      ) : (deliveriesQuery.data?.deliveries ?? []).length === 0 ? (
        <p className="muted small">暂无投递记录</p>
      ) : (
        <>
          <div className="button-row">
            <button
              type="button"
              className="button"
              onClick={() => void deliveriesQuery.refetch()}
            >
              {deliveriesQuery.isFetching ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
          <table className="io-table responsive-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>通道</th>
                <th>事项</th>
                <th>结果</th>
                <th>错误分类</th>
                <th>尝试</th>
                <th>失败原因</th>
              </tr>
            </thead>
            <tbody>
              {(deliveriesQuery.data?.deliveries ?? []).map((delivery, index) => (
                <tr key={`${delivery.deliveryKey}-${delivery.at}-${index}`}>
                  <td title={delivery.at}>{relativeTime(delivery.at)}</td>
                  <td>
                    <code>{delivery.channelId}</code>
                  </td>
                  <td>
                    {delivery.kind} · {delivery.projectName} · {delivery.agentTitle} · round{' '}
                    {delivery.round}
                  </td>
                  <td>
                    <span
                      className={`pill ${
                        delivery.status === 'sent'
                          ? 'good'
                          : delivery.status === 'failed'
                            ? 'bad'
                            : 'muted'
                      }`}
                    >
                      {deliveryStatusLabel(delivery.status)}
                    </span>
                    {delivery.duplicateRisk && (
                      <span className="muted small" title="结果未知，可能已送达">
                        {' '}
                        结果未知，可能已送达
                      </span>
                    )}
                  </td>
                  <td>{delivery.errorClass ?? '—'}</td>
                  <td>{delivery.attempt}</td>
                  <td title={delivery.errorMessage ?? ''}>
                    {delivery.errorMessage
                      ? delivery.errorMessage.length > 60
                        ? `${delivery.errorMessage.slice(0, 59)}…`
                        : delivery.errorMessage
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
