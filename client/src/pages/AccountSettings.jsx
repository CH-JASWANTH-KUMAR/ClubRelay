import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  UserCog,
  MailCheck,
  ShieldAlert,
  KeyRound,
  Trash2,
  PowerOff,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiClient, getApiErrorMessage, resetCsrfCache } from '../lib/apiClient';
import { isEmailEnabled } from '../lib/features';
import { PageHeader } from '../components/layout/PageHeader';
import { Card, CardHeader } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Input, Textarea } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';

export function AccountSettings() {
  const { user, refreshUser, logout } = useAuth();
  const { addToast } = useToast();
  const navigate = useNavigate();

  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);

  const [profileForm, setProfileForm] = useState({
    fullName: '',
    department: '',
    phone: '',
    avatarUrl: '',
  });
  const [savingProfile, setSavingProfile] = useState(false);

  const [emailForm, setEmailForm] = useState({
    newEmail: '',
    currentPassword: '',
  });
  const [changingEmail, setChangingEmail] = useState(false);

  const [passwordForm, setPasswordForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [changingPassword, setChangingPassword] = useState(false);

  const [resendingVerify, setResendingVerify] = useState(false);

  const [showDeactivateModal, setShowDeactivateModal] = useState(false);
  const [deactivateForm, setDeactivateForm] = useState({ password: '', reason: '', confirmation: '' });
  const [deactivating, setDeactivating] = useState(false);

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteForm, setDeleteForm] = useState({ password: '', reason: '', confirmation: '' });
  const [deleting, setDeleting] = useState(false);

  const loadAccountOverview = async () => {
    try {
      setLoading(true);
      const json = await apiClient.get('/api/v1/auth/account');
      const acc = json.data?.account || null;
      setAccount(acc);
      if (acc) {
        setProfileForm({
          fullName: acc.fullName || '',
          department: acc.department || '',
          phone: acc.phone || '',
          avatarUrl: acc.avatarUrl || '',
        });
      }
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to load account settings.'), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAccountOverview();
  }, []);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    try {
      setSavingProfile(true);
      await apiClient.patch('/api/v1/auth/account/profile', profileForm);
      addToast('Profile updated.', 'success');
      await refreshUser?.();
      await loadAccountOverview();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not update profile.'), 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleResendVerification = async () => {
    try {
      setResendingVerify(true);
      const json = await apiClient.post('/api/v1/auth/resend-verification', {});
      addToast(json?.message || 'Verification email sent.', 'success');
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not resend verification email.'), 'error');
    } finally {
      setResendingVerify(false);
    }
  };

  const handleChangeEmail = async (e) => {
    e.preventDefault();
    try {
      setChangingEmail(true);
      const payload = {
        newEmail: emailForm.newEmail.trim().toLowerCase(),
        ...(hasPassword ? { currentPassword: emailForm.currentPassword } : {}),
      };
      const json = await apiClient.post('/api/v1/auth/account/change-email', payload);
      addToast(json?.message || 'Email updated. Verify your new address.', 'success');
      setEmailForm({ newEmail: '', currentPassword: '' });
      await refreshUser?.();
      await loadAccountOverview();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not update email address.'), 'error');
    } finally {
      setChangingEmail(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      addToast('New password and confirmation do not match.', 'error');
      return;
    }
    try {
      setChangingPassword(true);
      const json = await apiClient.post('/api/v1/auth/change-password', {
        currentPassword: passwordForm.currentPassword,
        newPassword: passwordForm.newPassword,
      });
      addToast(json?.message || 'Password updated.', 'success');
      setPasswordForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      resetCsrfCache();
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Failed to change password.'), 'error');
    } finally {
      setChangingPassword(false);
    }
  };

  const handleDeactivate = async (e) => {
    e.preventDefault();
    try {
      setDeactivating(true);
      await apiClient.post('/api/v1/auth/account/deactivate', {
        ...(hasPassword ? { password: deactivateForm.password } : { confirmation: 'DEACTIVATE' }),
        ...(deactivateForm.reason.trim() ? { reason: deactivateForm.reason.trim() } : {}),
      });
      addToast('Account deactivated cleanly.', 'info');
      setShowDeactivateModal(false);
      await logout?.();
      navigate('/login');
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not deactivate account.'), 'error');
    } finally {
      setDeactivating(false);
    }
  };

  const handleDeleteAccount = async (e) => {
    e.preventDefault();
    try {
      setDeleting(true);
      await apiClient.post('/api/v1/auth/account/delete', {
        confirmation: deleteForm.confirmation,
        ...(hasPassword ? { password: deleteForm.password } : {}),
        ...(deleteForm.reason.trim() ? { reason: deleteForm.reason.trim() } : {}),
      });
      addToast('Account deleted and de-identified.', 'info');
      setShowDeleteModal(false);
      await logout?.();
      navigate('/login');
    } catch (err) {
      addToast(getApiErrorMessage(err, 'Could not delete account.'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  const emailEnabled = isEmailEnabled();
  const displayAccount = account || user;
  const hasPassword = Boolean(account?.hasPassword);
  const ownedActiveClubCount = account?.ownedActiveClubCount || 0;
  const isVerified = Boolean(displayAccount?.isEmailVerified);

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-12">
      <PageHeader
        title="Account & Security Settings"
        subtitle="Manage your profile identity, email verification, password credentials, and account lifecycle."
      />

      {/* Email Verification Banner */}
      <Card className={isVerified ? 'border-mint-200 bg-mint-50/40' : 'border-sunshine-300 bg-sunshine-50/40'}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isVerified ? 'bg-mint-100 text-mint-800' : 'bg-sunshine-100 text-sunshine-800'
              }`}
            >
              {isVerified ? <CheckCircle2 className="w-5 h-5" /> : <MailCheck className="w-5 h-5" />}
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-heading text-sm font-bold text-ink">{displayAccount?.email}</span>
                <Badge variant={isVerified ? 'approved' : 'proposed'} size="sm">
                  {isVerified
                    ? 'Email Verified'
                    : !emailEnabled
                    ? displayAccount?.emailVerificationRequired
                      ? 'Verification Required (Email Delivery Unavailable)'
                      : 'Unverified (Email Delivery Disabled)'
                    : displayAccount?.emailVerificationRequired
                    ? 'Verification Required'
                    : 'Unverified (Legacy Compatibility)'}
                </Badge>
              </div>
              <p className="text-xs text-mutedSlate">
                {isVerified
                  ? 'Your primary email address is verified and eligible for full workspace operations.'
                  : !emailEnabled
                  ? 'Email delivery is currently disabled, so email ownership cannot be verified right now.'
                  : 'Verify this address so password recovery, invitations, and organization ownership remain protected.'}
              </p>
            </div>
          </div>

          {!isVerified && emailEnabled && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={resendingVerify}
              onClick={handleResendVerification}
            >
              <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
              <span>{resendingVerify ? 'Sending...' : 'Send Verification Email'}</span>
            </Button>
          )}
        </div>
      </Card>

      {loading ? (
        <Card className="py-10 text-center text-xs text-mutedSlate">Loading account settings...</Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Profile Edit Card */}
          <Card>
            <CardHeader
              title="Profile Information"
              subtitle="Update your display name, department, and contact number."
              action={<UserCog className="w-4 h-4 text-brand-600" />}
            />
            <form onSubmit={handleSaveProfile} className="space-y-3.5">
              <Input
                label="Full Name"
                value={profileForm.fullName}
                onChange={(e) => setProfileForm((p) => ({ ...p, fullName: e.target.value }))}
                required
              />
              <Input
                label="Department"
                value={profileForm.department}
                onChange={(e) => setProfileForm((p) => ({ ...p, department: e.target.value }))}
                placeholder="e.g. Computer Science"
              />
              <Input
                label="Phone (Optional)"
                value={profileForm.phone}
                onChange={(e) => setProfileForm((p) => ({ ...p, phone: e.target.value }))}
                placeholder="+1-555-0100"
              />
              <Input
                label="Avatar URL (Optional)"
                value={profileForm.avatarUrl}
                onChange={(e) => setProfileForm((p) => ({ ...p, avatarUrl: e.target.value }))}
                placeholder="https://..."
              />
              <div className="pt-2">
                <Button type="submit" disabled={savingProfile}>
                  {savingProfile ? 'Saving...' : 'Save Profile'}
                </Button>
              </div>
            </form>
          </Card>

          {/* Email & Password Security Cards */}
          <div className="space-y-6">
            <Card>
              <CardHeader
                title="Change Primary Email"
                subtitle={
                  emailEnabled
                    ? 'Changing your email sends a new verification link and notifies your previous address.'
                    : 'Primary email changes are temporarily unavailable while email delivery is disabled.'
                }
              />
              {!emailEnabled ? (
                <p className="text-xs text-mutedSlate">
                  Email delivery is temporarily unavailable, so changing your primary email address is disabled.
                </p>
              ) : (
              <form onSubmit={handleChangeEmail} className="space-y-3">
                <Input
                  label="New Email Address"
                  type="email"
                  required
                  value={emailForm.newEmail}
                  onChange={(e) => setEmailForm((p) => ({ ...p, newEmail: e.target.value }))}
                  placeholder="new.address@university.edu"
                />
                {hasPassword && (
                  <Input
                    label="Current Password"
                    type="password"
                    required
                    value={emailForm.currentPassword}
                    onChange={(e) => setEmailForm((p) => ({ ...p, currentPassword: e.target.value }))}
                  />
                )}
                <Button type="submit" variant="secondary" disabled={changingEmail}>
                  {changingEmail ? 'Updating...' : 'Update Email Address'}
                </Button>
              </form>
              )}
            </Card>

            <Card>
              <CardHeader
                title="Change Password"
                subtitle="Updating your password immediately signs out all other active sessions."
                action={<KeyRound className="w-4 h-4 text-brand-600" />}
              />
              {hasPassword ? (
                <form onSubmit={handleChangePassword} className="space-y-3">
                  <Input
                    label="Current Password"
                    type="password"
                    required
                    value={passwordForm.currentPassword}
                    onChange={(e) =>
                      setPasswordForm((p) => ({ ...p, currentPassword: e.target.value }))
                    }
                  />
                  <Input
                    label="New Password (min. 8 chars)"
                    type="password"
                    required
                    minLength={8}
                    value={passwordForm.newPassword}
                    onChange={(e) =>
                      setPasswordForm((p) => ({ ...p, newPassword: e.target.value }))
                    }
                  />
                  <Input
                    label="Confirm New Password"
                    type="password"
                    required
                    value={passwordForm.confirmPassword}
                    onChange={(e) =>
                      setPasswordForm((p) => ({ ...p, confirmPassword: e.target.value }))
                    }
                  />
                  <Button type="submit" disabled={changingPassword}>
                    {changingPassword ? 'Updating Password...' : 'Update Password'}
                  </Button>
                </form>
              ) : (
                <p className="text-xs text-mutedSlate leading-relaxed">
                  You sign in using a social OAuth provider. Use the Forgot Password flow on the login page if you want to add a local password.
                </p>
              )}
            </Card>
          </div>
        </div>
      )}

      {/* Account Deactivation & Deletion Danger Zone */}
      <Card className="border-coral-200">
        <CardHeader
          title="Account Deactivation & Deletion"
          subtitle="Manage permanent account closure while preserving institutional audit trails and club history."
          action={<ShieldAlert className="w-4 h-4 text-coral-700" />}
        />

        {ownedActiveClubCount > 0 && (
          <div className="mb-4 p-3.5 rounded-xl bg-sunshine-50 border border-sunshine-200 text-xs text-sunshine-900 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-sunshine-700" />
            <span>
              You are currently the primary workspace owner of {ownedActiveClubCount} active organization(s). Transfer workspace ownership in Organization Settings before deactivating or deleting your account.
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDeactivateForm({ password: '', reason: '', confirmation: '' });
              setShowDeactivateModal(true);
            }}
          >
            <PowerOff className="w-4 h-4 mr-1.5 text-coral-700" />
            <span>Deactivate Account</span>
          </Button>
          <Button
            type="button"
            variant="danger"
            onClick={() => {
              setDeleteForm({ password: '', reason: '', confirmation: '' });
              setShowDeleteModal(true);
            }}
          >
            <Trash2 className="w-4 h-4 mr-1.5" />
            <span>Delete & Anonymize Account</span>
          </Button>
        </div>
      </Card>

      {/* Deactivate Confirmation Modal */}
      <Modal
        isOpen={showDeactivateModal}
        onClose={() => !deactivating && setShowDeactivateModal(false)}
        title="Deactivate Account"
      >
        <form onSubmit={handleDeactivate} className="space-y-4">
          <p className="text-xs text-charcoal-700 leading-relaxed">
            Deactivating disables login and revokes all active JWT sessions while preserving organization records and audit logs.
          </p>
          {hasPassword ? (
            <Input
              label="Confirm Current Password"
              type="password"
              required
              value={deactivateForm.password}
              onChange={(e) => setDeactivateForm((p) => ({ ...p, password: e.target.value }))}
            />
          ) : (
            <Input
              label="Type DEACTIVATE to confirm"
              required
              value={deactivateForm.confirmation}
              onChange={(e) => setDeactivateForm((p) => ({ ...p, confirmation: e.target.value }))}
              placeholder="DEACTIVATE"
            />
          )}
          <Textarea
            label="Reason (Optional)"
            rows={2}
            value={deactivateForm.reason}
            onChange={(e) => setDeactivateForm((p) => ({ ...p, reason: e.target.value }))}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={deactivating}
              onClick={() => setShowDeactivateModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="danger" disabled={deactivating}>
              {deactivating ? 'Deactivating...' : 'Confirm Deactivation'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Account Modal */}
      <Modal
        isOpen={showDeleteModal}
        onClose={() => !deleting && setShowDeleteModal(false)}
        title="Delete & Anonymize Account"
      >
        <form onSubmit={handleDeleteAccount} className="space-y-4">
          <p className="text-xs text-coral-800 bg-coral-50 border border-coral-200 rounded-lg p-3 leading-relaxed">
            Warning: Account deletion is irreversible. Your personal profile and credentials will be erased while shared club records and audit trails remain intact for institutional continuity.
          </p>
          {hasPassword && (
            <Input
              label="Confirm Current Password"
              type="password"
              required
              value={deleteForm.password}
              onChange={(e) => setDeleteForm((p) => ({ ...p, password: e.target.value }))}
            />
          )}
          <Input
            label="Type DELETE to confirm"
            required
            value={deleteForm.confirmation}
            onChange={(e) => setDeleteForm((p) => ({ ...p, confirmation: e.target.value }))}
            placeholder="DELETE"
          />
          <Textarea
            label="Reason (Optional)"
            rows={2}
            value={deleteForm.reason}
            onChange={(e) => setDeleteForm((p) => ({ ...p, reason: e.target.value }))}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="secondary"
              disabled={deleting}
              onClick={() => setShowDeleteModal(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="danger" disabled={deleting}>
              {deleting ? 'Deleting...' : 'Permanently Delete Account'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default AccountSettings;

