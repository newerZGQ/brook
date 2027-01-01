import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

interface PageTitleStore {
  title: string;
  setTitle: (title: string) => void;
}

const PageTitleContext = createContext<PageTitleStore | null>(null);

/**
 * Holds the title of the page currently rendered in the shell so the narrow
 * toolbar can show it in its centered slot (`UI-R-55` / `UI-R-81`).
 */
export function PageTitleProvider({ children }: { children: ReactNode }) {
  const [title, setTitle] = useState('');
  const value = useMemo<PageTitleStore>(() => ({ title, setTitle }), [title]);
  return <PageTitleContext.Provider value={value}>{children}</PageTitleContext.Provider>;
}

export function usePageTitle(): string {
  return useContext(PageTitleContext)?.title ?? '';
}

/** Register the current page title for as long as the caller is mounted. */
export function useRegisterPageTitle(title?: string): void {
  const setTitle = useContext(PageTitleContext)?.setTitle;
  useEffect(() => {
    if (!setTitle) return undefined;
    setTitle(title ?? '');
    return () => setTitle('');
  }, [setTitle, title]);
}
