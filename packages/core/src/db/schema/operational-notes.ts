/**
 * One Markdown note per host or project. The whole payload (markdown and the last known
 * owner name) is encrypted with the master key. Deleting the owner sets its id to NULL,
 * so the note survives as an orphan instead of being lost.
 */
export interface OperationalNotesTable {
  id: string;
  owner_kind: 'host' | 'project';
  host_id: string | null;
  project_id: string | null;
  payload_encrypted: string;
  created_at: number;
  updated_at: number;
}
