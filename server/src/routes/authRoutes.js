import express from 'express';
import {
  getCsrfToken,
  login,
  register,
  verifyEmail,
  resendVerification,
  forgotPassword,
  resetPassword,
  logout,
  getCurrentUser,
  updateActiveClubPreference,
  getProviders,
  googleAuth,
  googleCallback,
  githubAuth,
  githubCallback,
} from '../controllers/authController.js';
import {
  getAccountOverview,
  updateAccountProfile,
  changeAccountEmail,
  changePassword,
  deactivateAccount,
  deleteAccount,
} from '../controllers/accountController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireEmailEnabled } from '../middleware/featureFlags.js';

const router = express.Router();

router.get('/csrf-token', getCsrfToken);
router.get('/providers', getProviders);
router.post('/login', login);
router.post('/register', register);
router.post('/verify-email', requireEmailEnabled, verifyEmail);
router.post('/resend-verification', requireEmailEnabled, resendVerification);
router.post('/forgot-password', requireEmailEnabled, forgotPassword);
router.post('/reset-password', requireEmailEnabled, resetPassword);
router.post('/logout', logout);
router.get('/me', requireAuth, getCurrentUser);
router.put('/active-club', requireAuth, updateActiveClubPreference);

// Authenticated Account Lifecycle & Security Self-Service
router.post('/change-password', requireAuth, changePassword);
router.get('/account', requireAuth, getAccountOverview);
router.patch('/account/profile', requireAuth, updateAccountProfile);
router.post('/account/change-email', requireAuth, requireEmailEnabled, changeAccountEmail);
router.post('/account/deactivate', requireAuth, deactivateAccount);
router.post('/account/delete', requireAuth, deleteAccount);

// OAuth Routes
router.get('/google', googleAuth);
router.get('/google/callback', googleCallback);
router.get('/github', githubAuth);
router.get('/github/callback', githubCallback);

export default router;
