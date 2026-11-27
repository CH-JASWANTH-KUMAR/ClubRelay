const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'API_ERROR', details = null, cause = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.isNetworkError = status === 0 && code === 'NETWORK_ERROR';
    this.isAbortError = code === 'ABORT_ERROR';
    if (cause) this.cause = cause;
  }
}

function resolveUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  if (!API_BASE_URL) return path;
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

function defaultStatusMessage(status) {
  switch (status) {
    case 400:
      return 'The request could not be processed. Please review your input.';
    case 401:
      return 'Your session has expired or you are not signed in.';
    case 403:
      return 'You do not have permission to perform this action.';
    case 404:
      return 'The requested resource could not be found.';
    case 409:
      return 'A conflicting record already exists.';
    default:
      return status >= 500
        ? 'The server encountered an unexpected error. Please try again shortly.'
        : 'Request failed. Please try again.';
  }
}

async function parseResponseBody(response) {
  if (!response || response.status === 204) return null;

  if (typeof response.text === 'function') {
    const rawText = await response.text();
    if (!rawText || !rawText.trim()) return null;

    const contentType = response.headers?.get?.('content-type') || '';
    if (contentType && !contentType.toLowerCase().includes('application/json')) {
      try {
        return JSON.parse(rawText);
      } catch {
        return { _nonJson: true, _rawText: rawText };
      }
    }

    try {
      return JSON.parse(rawText);
    } catch {
      return { _malformedJson: true };
    }
  }

  if (typeof response.json === 'function') {
    try {
      return await response.json();
    } catch {
      return { _malformedJson: true };
    }
  }

  return null;
}

export function getApiErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  if (!err) return fallback;
  if (typeof err === 'string') return err;
  return err.message || fallback;
}

export async function apiRequest(path, options = {}) {
  const {
    method = 'GET',
    body,
    headers: customHeaders = {},
    signal,
    credentials = 'include',
    expectText = false,
  } = options;

  const headers = new Headers(customHeaders);
  let serializedBody = body;

  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const isBlob = typeof Blob !== 'undefined' && body instanceof Blob;
  const isSearchParams = typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams;

  if (isFormData) {
    headers.delete('Content-Type');
  } else if (body !== undefined && body !== null && !isBlob && !isSearchParams && typeof body === 'object') {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    serializedBody = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(resolveUrl(path), {
      method,
      headers,
      body: serializedBody,
      credentials,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new ApiError('Request was cancelled.', {
        status: 0,
        code: 'ABORT_ERROR',
        cause: err,
      });
    }
    throw new ApiError('Network error: Unable to reach the ClubRelay service.', {
      status: 0,
      code: 'NETWORK_ERROR',
      cause: err,
    });
  }

  const parsed = await parseResponseBody(response);

  if (!response.ok) {
    const status = response.status || 500;
    const message =
      parsed?.error?.message ||
      parsed?.message ||
      defaultStatusMessage(status);
    const code = parsed?.error?.code || `HTTP_${status}`;
    const details = parsed?.error?.details || null;

    throw new ApiError(message, { status, code, details });
  }

  if (expectText && parsed?._nonJson) {
    return parsed._rawText;
  }

  if (parsed?._malformedJson || parsed?._nonJson) {
    throw new ApiError('Server returned an unexpected response format.', {
      status: response.status || 200,
      code: 'MALFORMED_RESPONSE',
    });
  }

  return parsed;
}

export const apiClient = {
  request: apiRequest,
  get: (path, options = {}) => apiRequest(path, { ...options, method: 'GET' }),
  post: (path, body, options = {}) => apiRequest(path, { ...options, method: 'POST', body }),
  put: (path, body, options = {}) => apiRequest(path, { ...options, method: 'PUT', body }),
  patch: (path, body, options = {}) => apiRequest(path, { ...options, method: 'PATCH', body }),
  delete: (path, options = {}) => apiRequest(path, { ...options, method: 'DELETE' }),
};

export default apiClient;

