import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Mail, ArrowLeft, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { isEmailEnabled } from '../lib/features';
import { BrandLockup } from '../components/brand/BrandLockup';
import { Button } from '../components/ui/Button';

export function ForgotPassword() {
  const emailEnabled = isEmailEnabled();
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submittedMessage, setSubmittedMessage] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email.trim()) {
      setError('Enter your email address.');
      return;
    }

    try {
      setSubmitting(true);
      setError('');
      const json = await apiClient.post('/api/v1/auth/forgot-password', {
        email: email.trim().toLowerCase(),
      });
      setSubmittedMessage(
        json?.message || 'If an account matches that email, a password reset link has been sent.'
      );
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to process recovery request right now.'));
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
              <Mail className="w-5 h-5" />
            </div>
            <h1 className="font-heading text-xl font-extrabold text-ink">Reset your password</h1>
            <p className="text-xs text-mutedSlate leading-relaxed">
              Enter your institutional or personal account email and we will send a single-use recovery link.
            </p>
          </div>

          {!emailEnabled ? (
            <div className="space-y-4">
              <div
                role="status"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-sunshine-50 border border-sunshine-300 text-xs text-ink-800"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-sunshine-800" />
                <span>
                  Email-based password recovery is temporarily unavailable because email delivery is disabled.
                  If you are signed in, you can change your password in Account Settings.
                </span>
              </div>
              <Link
                to="/login"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-600 hover:underline"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Return to Sign In
              </Link>
            </div>
          ) : submittedMessage ? (
            <div className="space-y-4">
              <div
                role="status"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-mint-50 border border-mint-200 text-xs text-mint-800"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-mint-700" />
                <span>{submittedMessage}</span>
              </div>
              <Link
                to="/login"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-600 hover:underline"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Return to Sign In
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

              <div>
                <label htmlFor="forgot-email" className="block text-xs font-semibold text-ink mb-1.5">
                  Account Email
                </label>
                <input
                  id="forgot-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@university.edu"
                  className="w-full h-11 rounded-xl border border-border bg-white px-3.5 text-sm text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                />
              </div>

              <Button type="submit" className="w-full" disabled={submitting}>
                {submitting && <Loader2 className="w-4 h-4 animate-spin mr-1.5" />}
                <span>{submitting ? 'Sending link...' : 'Send Recovery Link'}</span>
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

export default ForgotPassword;

