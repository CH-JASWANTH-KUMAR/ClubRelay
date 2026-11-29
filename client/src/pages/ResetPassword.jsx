import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { KeyRound, CheckCircle2, AlertCircle, Loader2, ArrowLeft } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { BrandLockup } from '../components/brand/BrandLockup';
import { Button } from '../components/ui/Button';

export function ResetPassword() {
  const [searchParams] = useSearchParams();
  const initialToken = searchParams.get('token') || '';

  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!token.trim()) {
      setError('A valid reset token is required.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    try {
      setSubmitting(true);
      setError('');
      const json = await apiClient.post('/api/v1/auth/reset-password', {
        token: token.trim(),
        newPassword,
      });
      setSuccessMsg(
        json?.message || 'Password has been reset cleanly. All prior sessions were invalidated.'
      );
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not reset password. The link may have expired.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="flex justify-center">
          <Link to="/">
            <BrandLockup size="sm" variant="color" />
          </Link>
        </div>

        <div className="rounded-2xl bg-surface border border-border shadow-card p-6 sm:p-8 space-y-5">
          <div className="space-y-1.5">
            <div className="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center mb-2">
              <KeyRound className="w-5 h-5" />
            </div>
            <h1 className="font-heading text-xl font-extrabold text-ink">Choose a new password</h1>
            <p className="text-xs text-mutedSlate leading-relaxed">
              Resetting your password immediately revokes previous sessions across all devices.
            </p>
          </div>

          {successMsg ? (
            <div className="space-y-4">
              <div
                role="status"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-mint-50 border border-mint-200 text-xs text-mint-800"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-mint-700" />
                <span>{successMsg}</span>
              </div>
              <Link
                to="/login"
                className="w-full h-11 inline-flex items-center justify-center rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-semibold"
              >
                Sign In with New Password
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 p-3 rounded-xl bg-coral-50 border border-coral-200 text-xs text-coral-800"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {!initialToken && (
                <div>
                  <label htmlFor="reset-token" className="block text-xs font-semibold text-ink mb-1.5">
                    Reset Token
                  </label>
                  <input
                    id="reset-token"
                    type="text"
                    required
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="Paste your reset token..."
                    className="w-full h-11 rounded-xl border border-border bg-white px-3.5 text-sm text-ink focus:border-brand-500 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label htmlFor="reset-new-password" className="block text-xs font-semibold text-ink mb-1.5">
                  New Password
                </label>
                <input
                  id="reset-new-password"
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full h-11 rounded-xl border border-border bg-white px-3.5 text-sm text-ink focus:border-brand-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="reset-confirm-password" className="block text-xs font-semibold text-ink mb-1.5">
                  Confirm New Password
                </label>
                <input
                  id="reset-confirm-password"
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  className="w-full h-11 rounded-xl border border-border bg-white px-3.5 text-sm text-ink focus:border-brand-500 focus:outline-none"
                />
              </div>

              <Button type="submit" className="w-full" disabled={submitting}>
                {submitting && <Loader2 className="w-4 h-4 animate-spin mr-1.5" />}
                <span>{submitting ? 'Updating Password...' : 'Reset Password'}</span>
              </Button>

              <div className="text-center">
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-600 hover:text-brand-600"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign In
                </Link>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export default ResetPassword;

