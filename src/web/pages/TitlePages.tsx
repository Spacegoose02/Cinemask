import type { ReactNode } from 'react';
import { FamilyPanel } from '../components/FamilyPanel';
import { FileDetails } from '../components/FileDetails';
import { FilesPanel } from '../components/FilesPanel';
import { MediaActions } from '../components/MediaActions';
import { MediaDetailPage, type MediaDetail } from './MediaDetail';

// Movie and show pages with their actions and file panels, in one chunk that loads on first open.

const panels = (m: MediaDetail) => (
  <>
    <FamilyPanel m={m} />
    {/* A show's files are in its Seasons section instead (see `seasons`). */}
    {m.kind === 'movie' && <FilesPanel m={m} />}
    <FileDetails m={m} />
  </>
);
const seasons = (m: MediaDetail, standard: ReactNode) => <FilesPanel m={m} standard={standard} />;
const actions = (m: MediaDetail) => <MediaActions m={m} />;

export function MoviePage() {
  return <MediaDetailPage kind="movie" actions={actions} panels={panels} />;
}

export function ShowPage() {
  return <MediaDetailPage kind="show" actions={actions} panels={panels} seasons={seasons} />;
}
