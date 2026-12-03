import React, { useState, useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MailCheck, CheckCircle2, AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/apiClient';
import { isEmailEnabled } from '../lib/features';
import { useAuth } from '../context/AuthContext';
import { BrandLockup } from '../components/brand/BrandLockup';
import { Button } from '../components/ui/Button';

export function VerifyEmail() {
  const emailEnabled = isEmailEnabled();
  const [searchParams] = useSearchParams();
  const { user, refreshUser } = useAuth();
  const urlToken = searchParams.get('token') || '';
  const attemptedAutoVerifyRef = useRef(false);

  const [tokenInput, setTokenInput] = useState(urlToken);
  const [status, setStatus] = useState(urlToken ? 'verifying' : 'idle'); // idle | verifying | verified | error
  const [errorMessage, setErrorMessage] = useState('');
  const [resendEmail, setResendEmail] = useState(user?.email || '');
  const [resendMessage, setResendMessage] = useState('');
  const [resending, setResending] = useState(false);

  const runVerification = async (rawToken) => {
    const clean = String(rawToken || '').trim();
    if (!clean) {
      setStatus('error');
      setErrorMessage('Provide your verification token from the confirmation email.');
      return;
    }

    try {
      setStatus('verifying');
      setErrorMessage('');
      await apiClient.post('/api/v1/auth/verify-email', { token: clean });
      setStatus('verified');
      if (user && typeof refreshUser === 'function') {
        await refreshUser();
      }
    } catch (err) {
      setStatus('error');
      setErrorMessage(
        getApiErrorMessage(err, 'Verification link is invalid or has expired.')
      );
    }
  };

  useEffect(() => {
    if (emailEnabled && urlToken && !attemptedAutoVerifyRef.current) {
      attemptedAutoVerifyRef.current = true;
      runVerification(urlToken);
    }
  }, [emailEnabled, urlToken]);

  const handleResend = async (e) => {
    e?.preventDefault();
    try {
      setResending(true);
      setResendMessage('');
      const body = user ? {} : { email: resendEmail.trim().toLowerCase() };
      const json = await apiClient.post('/api/v1/auth/resend-verification', body);
      setResendMessage(
        json?.message || 'If an unverified account matches, a new verification email has been sent.'
      );
    } catch (err) {
      setErrorMessage(getApiErrorMessage(err, 'Could not resend verification email right now.'));
    } finally {
      setResending(false);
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
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center shrink-0">
              <MailCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-heading text-lg font-extrabold text-ink">Verify your email</h1>
              <p className="text-xs text-mutedSlate">
                Confirm ownership of your address to unlock organization workflows.
              </p>
            </div>
          </div>

          {!emailEnabled ? (
            <div className="space-y-4">
              <div
                role="status"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-sunshine-50 border border-sunshine-300 text-xs text-ink-800"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-sunshine-800" />
                <span>
                  Email verification is temporarily unavailable because transactional email delivery is disabled.
                </span>
              </div>
              <Link
                to={user ? '/onboarding' : '/login'}
                className="w-full h-11 inline-flex items-center justify-center rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-semibold"
              >
                {user ? 'Continue to Workspace' : 'Sign In'}
              </Link>
            </div>
          ) : (
            <>
          {status === 'verifying' && (
            <div className="py-6 text-center text-xs text-mutedSlate flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-brand-600" />
              <span>Verifying token...</span>
            </div>
          )}

          {status === 'verified' && (
            <div className="space-y-4">
              <div
                role="status"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-mint-50 border border-mint-200 text-xs text-mint-800"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-mint-700" />
                <span>Email address verified cleanly! Full ClubRelay access is now active.</span>
              </div>
              <Link
                to={user ? '/onboarding' : '/login'}
                className="w-full h-11 inline-flex items-center justify-center rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-semibold"
              >
                {user ? 'Continue to Workspace' : 'Sign In'}
              </Link>
            </div>
          )}

          {status !== 'verified' && status !== 'verifying' && (
            <>
              {status === 'error' && errorMessage && (
                <div
                  role="alert"
                  className="flex items-start gap-2 p-3 rounded-xl bg-coral-50 border border-coral-200 text-xs text-coral-800"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runVerification(tokenInput);
                }}
                className="space-y-3"
              >
                <div>
                  <label htmlFor="verify-token-input" className="block text-xs font-semibold text-ink mb-1.5">
                    Verification Token
                  </label>
                  <input
                    id="verify-token-input"
                    type="text"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Paste token from verification email..."
                    className="w-full h-11 rounded-xl border border-border bg-white px-3.5 text-sm text-ink focus:border-brand-500 focus:outline-none"
                  />
                </div>
                <Button type="submit" className="w-full">
                  Verify Email Address
                </Button>
              </form>

              <div className="pt-4 border-t border-border space-y-2.5">
                <p className="text-xs font-semibold text-ink">Need a fresh link?</p>
                {resendMessage && (
                  <p className="text-xs text-mint-700 font-medium">{resendMessage}</p>
                )}
                <form onSubmit={handleResend} className="flex gap-2">
                  {!user && (
                    <input
                      type="email"
                      required
                      value={resendEmail}
                      onChange={(e) => setResendEmail(e.target.value)}
                      placeholder="name@university.edu"
                      aria-label="Account email for verification resend"
                      className="flex-1 h-9 rounded-lg border border-border bg-white px-3 text-xs text-ink"
                    />
                  )}
                  <Button type="submit" size="sm" variant="secondary" disabled={resending}>
                    <RefreshCw className="w-3.5 h-3.5 mr-1" />
                    <span>{resending ? 'Sending...' : 'Resend Link'}</span>
                  </Button>
                </form>
              </div>
            </>
          )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default VerifyEmail;

