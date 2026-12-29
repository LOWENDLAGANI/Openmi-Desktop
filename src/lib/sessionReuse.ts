import type { SessionSummary } from '../types/openmi';

export interface EmptySessionMatchInput {
  sessions: SessionSummary[];
  workspacePath: string;
  activeSessionId: string | null;
  activeSessionHasTurns: boolean;
  runningSessionId: string | null;
}

export function sameWorkspacePath(a: string, b: string): boolean {
  const normalize = (p: string) =>
    p.trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
  return normalize(a) === normalize(b);
}

export function isSessionEmpty(
  session: SessionSummary,
  activeSessionId: string | null,
  activeSessionHasTurns: boolean,
  runningSessionId: string | null
): boolean {
  if (session.eventCount > 0 || session.checkpointCount > 0) return false;
  if (runningSessionId && session.sessionId === runningSessionId) return false;
  if (activeSessionId && session.sessionId === activeSessionId && activeSessionHasTurns) {
    return false;
  }
  return true;
}

/**
 * Finds an existing empty/unused session for the given workspace so creating a
 * "New thread" or switching folders reuses it instead of spamming blank threads
 * in the sidebar.
 */
export function findReusableEmptySession(
  input: EmptySessionMatchInput
): SessionSummary | null {
  const {
    sessions,
    workspacePath,
    activeSessionId,
    activeSessionHasTurns,
    runningSessionId,
  } = input;

  // Prefer keeping the currently active session if it is already empty for this workspace
  if (activeSessionId) {
    const current = sessions.find((s) => s.sessionId === activeSessionId);
    if (
      current &&
      sameWorkspacePath(current.workspacePath, workspacePath) &&
      isSessionEmpty(current, activeSessionId, activeSessionHasTurns, runningSessionId)
    ) {
      return current;
    }
  }

  // Otherwise reuse the most recent empty/unused session for this workspace
  return (
    sessions.find(
      (s) =>
        sameWorkspacePath(s.workspacePath, workspacePath) &&
        isSessionEmpty(s, activeSessionId, activeSessionHasTurns, runningSessionId)
    ) ?? null
  );
}

/**
 * Filters out empty/unused sessions from the sidebar so blank threads never
 * clutter the thread list before a first prompt has been sent.
 */
export function filterSidebarSessions(
  sessions: SessionSummary[],
  runningSessionId: string | null
): SessionSummary[] {
  return sessions.filter(
    (s) =>
      s.eventCount > 0 ||
      s.checkpointCount > 0 ||
      (runningSessionId !== null && s.sessionId === runningSessionId)
  );
}
