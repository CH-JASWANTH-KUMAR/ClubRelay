export function parseBooleanFeatureFlag(rawValue, defaultValue = true) {
  if (rawValue === undefined || rawValue === null) return defaultValue;
  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === '') return defaultValue;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  return defaultValue;
}

export function isAttachmentsEnabled(envOverride = import.meta.env) {
  return parseBooleanFeatureFlag(envOverride?.VITE_ATTACHMENTS_ENABLED, true);
}

export function isEmailEnabled(envOverride = import.meta.env) {
  return parseBooleanFeatureFlag(envOverride?.VITE_EMAIL_ENABLED, true);
}
