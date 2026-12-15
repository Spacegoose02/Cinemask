import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** Original languages offered by Discover, Account and Settings → Metadata (TMDB two-letter codes). */
export const TITLE_LANGUAGES = [
  ['en', 'English'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh', 'Chinese'],
  ['hi', 'Hindi'],
  ['pt', 'Portuguese'],
  ['sv', 'Swedish'],
  ['da', 'Danish'],
  ['no', 'Norwegian'],
  ['nl', 'Dutch'],
] as const;

export const titleLanguageName = (code: string | null | undefined) => TITLE_LANGUAGES.find(([c]) => c === code)?.[1] ?? code ?? '';

export interface TitleLanguage {
  /** null follows the server default, 'any' shows every language. */
  choice: string | null;
  serverDefault: string | null;
  /** What applies now; null means every language. */
  effective: string | null;
}

export const useTitleLanguage = () => useQuery({ queryKey: ['title-language'], queryFn: () => api<TitleLanguage>('/api/auth/title-language') });
