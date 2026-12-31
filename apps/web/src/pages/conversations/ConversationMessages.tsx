import type { ConversationDetail } from '@brook/contracts';
import remarkGfm from 'remark-gfm';
import { formatDateTime } from '../../components';
import { renderMessageText } from '../../conversation-messages';
import { MarkdownContent } from '../../markdown-content';
import { remarkProjectLinks } from '../../remark-project-links';

export function ConversationMessages({ conversation }: { conversation: ConversationDetail }) {
  return (
    <div className="agent-messages conversation-messages" aria-live="polite">
      {conversation.messages.length === 0 ? (
        <p className="muted">
          Ask for a change in plain language. The assistant reads the current library first,
          validates a draft, then writes through Brook tools. Pick a bound Workflow or Blueprint
          to run work.
        </p>
      ) : (
        conversation.messages.map((message, index) => (
          <div
            key={`${message.at}-${index}`}
            className={`agent-message agent-message-${message.role}`}
          >
            <div className="agent-message-meta">
              {message.role === 'user' ? 'You' : 'Assistant'} · {formatDateTime(message.at)}
            </div>
            {message.role === 'assistant' ? (
              <MarkdownContent
                text={message.text}
                className="agent-message-text agent-message-markdown"
                remarkPlugins={[remarkGfm, remarkProjectLinks]}
              />
            ) : (
              <div className="agent-message-text">{renderMessageText(message.text)}</div>
            )}
          </div>
        ))
      )}
      {conversation.running && (
        <div className="agent-running" role="status">
          <span className="agent-running-dot" aria-hidden="true" />
          Assistant is working…
        </div>
      )}
    </div>
  );
}
