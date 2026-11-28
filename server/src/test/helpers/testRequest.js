import supertest from 'supertest';

const MUTATING_METHODS = new Set(['post', 'put', 'patch', 'delete']);

// Map cr_auth_token value -> paired cr_csrf_token issued by the same login/OAuth response
const csrfByAuthToken = new Map();

function parseCookiePairs(cookieHeaderValue) {
  const entries = Array.isArray(cookieHeaderValue)
    ? cookieHeaderValue
    : typeof cookieHeaderValue === 'string'
    ? [cookieHeaderValue]
    : [];

  let authToken = null;
  let csrfToken = null;
  const serialized = [];

  for (const item of entries) {
    const raw = String(item);
    const kv = raw.split(';')[0].trim();
    if (kv) serialized.push(kv);

    const authMatch = raw.match(/(?:^|;\s*)cr_auth_token=([^;]+)/);
    if (authMatch && authMatch[1]) {
      authToken = decodeURIComponent(authMatch[1]);
    }
    const csrfMatch = raw.match(/(?:^|;\s*)cr_csrf_token=([^;]+)/);
    if (csrfMatch && csrfMatch[1]) {
      csrfToken = decodeURIComponent(csrfMatch[1]);
    }
  }

  return { authToken, csrfToken, serialized };
}

function captureResponseCookies(res) {
  const setCookies = res?.headers?.['set-cookie'];
  if (!setCookies) return;
  const { authToken, csrfToken } = parseCookiePairs(setCookies);
  if (authToken && csrfToken) {
    csrfByAuthToken.set(authToken, csrfToken);
  }
}

/**
 * Compatibility Supertest wrapper for pre-CSRF integration suites:
 * tracks `cr_csrf_token` paired with `cr_auth_token` from login/OAuth responses
 * so legacy tests that pass only `cr_auth_token` keep working while raw `supertest`
 * remains completely strict for Package 4 CSRF security tests.
 */
export default function testRequest(app) {
  const agent = supertest(app);

  return new Proxy(agent, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value !== 'function') return value;

      return (...args) => {
        const req = value.apply(target, args);
        const origEnd = req.end.bind(req);
        req.end = (cb) =>
          origEnd((err, res) => {
            if (res) captureResponseCookies(res);
            cb(err, res);
          });

        if (!MUTATING_METHODS.has(String(prop))) {
          return req;
        }

        let hasExplicitCsrf = false;
        const origSet = req.set.bind(req);
        req.set = (field, val) => {
          const handleCookieValue = (cookieVal) => {
            const { authToken, csrfToken, serialized } = parseCookiePairs(cookieVal);
            let effectiveCsrf = csrfToken;
            let finalCookie = cookieVal;

            if (!effectiveCsrf && authToken && csrfByAuthToken.has(authToken)) {
              effectiveCsrf = csrfByAuthToken.get(authToken);
              finalCookie = [...serialized, `cr_csrf_token=${effectiveCsrf}`].join('; ');
            }

            if (effectiveCsrf && !hasExplicitCsrf) {
              origSet('X-CSRF-Token', effectiveCsrf);
            }
            return finalCookie;
          };

          if (typeof field === 'string') {
            const lower = field.toLowerCase();
            if (lower === 'x-csrf-token') {
              hasExplicitCsrf = true;
              return origSet(field, val);
            }
            if (lower === 'cookie') {
              return origSet(field, handleCookieValue(val));
            }
            return origSet(field, val);
          }

          if (field && typeof field === 'object') {
            const nextHeaders = { ...field };
            for (const [k, v] of Object.entries(nextHeaders)) {
              if (k.toLowerCase() === 'x-csrf-token') hasExplicitCsrf = true;
              if (k.toLowerCase() === 'cookie') {
                nextHeaders[k] = handleCookieValue(v);
              }
            }
            return origSet(nextHeaders);
          }

          return origSet(field, val);
        };

        return req;
      };
    },
  });
}
