import { useOutletContext } from 'react-router-dom';

export interface ShellOutletContext {
  /** Equivalent to the old ConversationsPage.startNewConversation. */
  startNewConversation(): void;
  creatingNew: boolean;
}

export function useShellContext(): ShellOutletContext {
  return useOutletContext<ShellOutletContext>();
}
