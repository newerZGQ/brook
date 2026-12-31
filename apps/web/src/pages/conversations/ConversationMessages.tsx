import type { ConversationDetail } from '@brook/contracts';
import { useEffect, useLayoutEffect, useRef } from 'react';
import remarkGfm from 'remark-gfm';
import { formatDateTime } from '../../components';
import { renderMessageText } from '../../conversation-messages';
import { MarkdownContent } from '../../markdown-content';
import { remarkProjectLinks } from '../../remark-project-links';

/** Reading distance (px) from the bottom that still counts as "watching the newest message". */
const BOTTOM_THRESHOLD = 24;

// The jump to the newest message must happen before the browser paints, otherwise opening a
// conversation flashes the oldest message first. Server rendering has no layout effects, so
// fall back to useEffect there (which keeps React's SSR warning away).
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function ConversationMessages({ conversation }: { conversation: ConversationDetail }) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  const messageCountRef = useRef<number | null>(null);
  const followNewestRef = useRef(true);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const handleScroll = () => {
      // Only follow new output while the reader is already at the bottom, so scrolling up
      // to read earlier messages is not undone by the next update.
      followNewestRef.current =
        list.scrollHeight - list.scrollTop - list.clientHeight <= BOTTOM_THRESHOLD;
    };
    list.addEventListener('scroll', handleScroll, { passive: true });
    return () => list.removeEventListener('scroll', handleScroll);
  }, []);

  // Runs on every render (no dependency array) so late layout changes inside the transcript
  // keep the viewport pinned to the newest message.
  useIsomorphicLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (conversationIdRef.current !== conversation.id) {
      // Opening a different conversation always starts at its newest message.
      conversationIdRef.current = conversation.id;
      messageCountRef.current = null;
      followNewestRef.current = true;
    }
    const count = conversation.messages.length;
    const previousCount = messageCountRef.current;
    messageCountRef.current = count;
    if (
      previousCount !== null &&
      count > previousCount &&
      conversation.messages.slice(previousCount).some((message) => message.role === 'user')
    ) {
      // The owner just sent a message (a fast reply may already be appended with it): show the
      // newest turn even if they had scrolled up to read history.
      followNewestRef.current = true;
    }
    if (!followNewestRef.current) return;
    list.scrollTop = list.scrollHeight;
  });

  return (
    <div ref={listRef} className="agent-messages conversation-messages" aria-live="polite">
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
