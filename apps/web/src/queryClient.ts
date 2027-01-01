import { QueryClient } from '@tanstack/react-query';

/**
 * Shared query client. Switching workspaces clears every cached query so no
 * data from the previous workspace can be shown for the new one.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 0,
    },
  },
});
