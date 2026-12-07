// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/** Thrown for any response that is not a success, carrying the server's own explanation. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** A machine-readable reason, when the server gives one. */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Called when the server says the session is gone, so the app can show the sign-in screen. */
let onSignedOut: () => void = () => undefined;
export function setSignedOutHandler(handler: () => void): void {
  onSignedOut = handler;
}

/**
 * Called when a change needs the password again. Resolves true once the user has given
 * it and the server has accepted it, false if they chose not to.
 */
let askPassword: () => Promise<boolean> = () => Promise.resolve(false);
export function setPasswordPrompt(prompt: () => Promise<boolean>): void {
  askPassword = prompt;
}

const CONFIRM_PASSWORD = 'confirm-password';

async function send<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      // The server refuses any change that does not carry this header.
      ...(method === 'POST' ? { 'content-type': 'application/json', 'x-sigil-factory': '1' } : {}),
    },
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
  });
  if (!response.ok) {
    let message = `The server answered ${response.status}.`;
    let code: string | undefined;
    try {
      const parsed = (await response.json()) as { error?: string; code?: string };
      if (parsed.error) {
        message = parsed.error;
      }
      code = parsed.code;
    } catch {
      // Keep the generic message.
    }
    if (response.status === 401 && !path.startsWith('/api/auth/')) {
      onSignedOut();
    }
    throw new ApiError(response.status, message, code);
  }
  return (await response.json()) as T;
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  try {
    return await send<T>(method, path, body);
  } catch (error) {
    // A sensitive change: ask for the password, then make the same request once more.
    if (error instanceof ApiError && error.code === CONFIRM_PASSWORD && (await askPassword())) {
      return send<T>(method, path, body);
    }
    throw error;
  }
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  /** Gives the password again, which unlocks sensitive changes for a few minutes. */
  confirmPassword: (password: string) => send<{ confirmed: boolean }>('POST', '/api/auth/confirm', { password }),
};
