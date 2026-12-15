import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { Field } from './ui';
import { useT } from '../lib/i18n';
import { TITLE_LANGUAGES, titleLanguageName, useTitleLanguage } from '../lib/titleLanguage';

/** Account → "Only show shows and movies in": follow the server default, pick a language or see them all. */
export function TitleLanguagePicker() {
  const t = useT();
  const qc = useQueryClient();
  const q = useTitleLanguage();
  const [error, setError] = useState('');
  if (!q.data) return null;
  const server = q.data.serverDefault;
  const choose = async (v: string) => {
    setError('');
    try {
      await api('/api/auth/title-language', { method: 'PUT', body: { choice: v || null } });
      // Every browsing row changes, so refetch everything.
      await qc.invalidateQueries();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <section className="card space-y-3">
      <h2 className="font-semibold">{t('Shows and movies')}</h2>
      <Field label={t('Only show shows and movies originally in')} hint={t('Applies to Home rows, Search, Discover and recommendations. What is already on the server, in lists and in collections always shows.')}>
        <select className="input sm:w-auto" value={q.data.choice ?? ''} onChange={(e) => void choose(e.target.value)}>
          <option value="">{server ? t('Server default ({language})', { language: titleLanguageName(server) }) : t('Server default (every language)')}</option>
          <option value="any">{t('Every language')}</option>
          {TITLE_LANGUAGES.map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </Field>
      {error && <p className="text-sm text-danger">{error}</p>}
    </section>
  );
}
