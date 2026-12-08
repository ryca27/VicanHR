export async function postToBackend<T = unknown>(path: string, payload: unknown, forbiddenMessage = 'Sign in with an admin or finance account to upload attendance.', method: 'POST' | 'PATCH' = 'POST'): Promise<T> {
  const csrf = await fetch('/api/auth/csrf/');
  if (!csrf.ok) throw new Error('Could not reach the backend.');
  const { csrfToken } = await csrf.json();
  const response = await fetch(path, {
    method,
    headers: payload instanceof FormData ? { 'X-CSRFToken': csrfToken } :
      { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken },
    body: payload instanceof FormData ? payload : JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error((response.status === 403
      ? forbiddenMessage
      : body.detail || body.file || `Request failed (HTTP ${response.status}).`));
  }
  return response.json();
}
