import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './context/ToastContext';
import { ErrorBoundary } from './components/ui/ErrorBoundary';

function lazyNamed(loader, exportName) {
  return lazy(() => loader().then((mod) => ({ default: mod[exportName] || mod.default })));
}

const AppLayout = lazyNamed(() => import('./components/layout/AppLayout'), 'AppLayout');
const LandingPage = lazyNamed(() => import('./pages/LandingPage'), 'LandingPage');
const Login = lazyNamed(() => import('./pages/Login'), 'Login');
const ForgotPassword = lazyNamed(() => import('./pages/ForgotPassword'), 'ForgotPassword');
const ResetPassword = lazyNamed(() => import('./pages/ResetPassword'), 'ResetPassword');
const VerifyEmail = lazyNamed(() => import('./pages/VerifyEmail'), 'VerifyEmail');
const AccountSettings = lazyNamed(() => import('./pages/AccountSettings'), 'AccountSettings');
const AcceptInvitation = lazyNamed(() => import('./pages/AcceptInvitation'), 'AcceptInvitation');
const Onboarding = lazyNamed(() => import('./pages/Onboarding'), 'Onboarding');
const CreateClubWizard = lazyNamed(() => import('./pages/CreateClubWizard'), 'CreateClubWizard');
const CampusDashboard = lazyNamed(() => import('./pages/CampusDashboard'), 'CampusDashboard');
const ClubDashboard = lazyNamed(() => import('./pages/ClubDashboard'), 'ClubDashboard');
const StructureBuilder = lazyNamed(() => import('./pages/StructureBuilder'), 'StructureBuilder');
const OrganizationSettings = lazyNamed(() => import('./pages/OrganizationSettings'), 'OrganizationSettings');
const EventsList = lazyNamed(() => import('./pages/EventsList'), 'EventsList');
const EventDetail = lazyNamed(() => import('./pages/EventDetail'), 'EventDetail');
const KnowledgeBase = lazyNamed(() => import('./pages/KnowledgeBase'), 'KnowledgeBase');
const Directory = lazyNamed(() => import('./pages/Directory'), 'Directory');
const Decisions = lazyNamed(() => import('./pages/Decisions'), 'Decisions');
const HandoverCenter = lazyNamed(() => import('./pages/HandoverCenter'), 'HandoverCenter');
const ProjectsList = lazyNamed(() => import('./pages/ProjectsList'), 'ProjectsList');
const ProjectDetail = lazyNamed(() => import('./pages/ProjectDetail'), 'ProjectDetail');
const MeetingsList = lazyNamed(() => import('./pages/MeetingsList'), 'MeetingsList');
const MeetingDetail = lazyNamed(() => import('./pages/MeetingDetail'), 'MeetingDetail');
const FacultyApprovals = lazyNamed(() => import('./pages/FacultyApprovals'), 'FacultyApprovals');
const AnnualReports = lazyNamed(() => import('./pages/AnnualReports'), 'AnnualReports');
const Members = lazyNamed(() => import('./pages/Members'), 'Members');
const MyWork = lazyNamed(() => import('./pages/MyWork'), 'MyWork');

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 2, // 2 minutes
      retry: 1,
    },
  },
});

function RouteLoadingFallback() {
  return (
    <div className="min-h-screen bg-canvas flex items-center justify-center text-xs text-mutedSlate font-medium">
      Loading workspace…
    </div>
  );
}

function RouterErrorBoundary({ children }) {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <ErrorBoundary
      resetKeys={[location.pathname, location.search]}
      onNavigateHome={(path) => navigate(path || '/')}
    >
      {children}
    </ErrorBoundary>
  );
}

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center text-xs text-mutedSlate font-medium">
        Verifying session…
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return children;
}

export function AppRoutes() {
  return (
    <RouterErrorBoundary>
      <Suspense fallback={<RouteLoadingFallback />}>
        <Routes>
          {/* Public Marketing Landing Page */}
          <Route path="/" element={<LandingPage />} />

          {/* Public Login, Sign Up & Account Recovery */}
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Login initialTab="register" />} />
          <Route path="/register" element={<Login initialTab="register" />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/invitations/accept" element={<AcceptInvitation />} />

          {/* Protected Application Workspace */}
          <Route
            element={
              <ProtectedRoute>
                <AppLayout />
              </ProtectedRoute>
            }
          >
            <Route path="/account" element={<AccountSettings />} />
            <Route path="/onboarding" element={<Onboarding />} />
            <Route path="/clubs/create" element={<CreateClubWizard />} />
            <Route path="/clubs/create/:clubId" element={<CreateClubWizard />} />
            <Route path="/campus" element={<CampusDashboard />} />
            <Route path="/my-work" element={<MyWork />} />
            <Route path="/faculty/approvals" element={<FacultyApprovals />} />
            <Route path="/clubs/:clubId" element={<ClubDashboard />} />
            <Route path="/clubs/:clubId/structure" element={<StructureBuilder />} />
            <Route path="/clubs/:clubId/settings" element={<OrganizationSettings />} />
            <Route path="/clubs/:clubId/events" element={<EventsList />} />
            <Route path="/clubs/:clubId/events/:eventId" element={<EventDetail />} />
            <Route path="/clubs/:clubId/projects" element={<ProjectsList />} />
            <Route path="/clubs/:clubId/projects/:projectId" element={<ProjectDetail />} />
            <Route path="/clubs/:clubId/meetings" element={<MeetingsList />} />
            <Route path="/clubs/:clubId/meetings/:meetingId" element={<MeetingDetail />} />
            <Route path="/clubs/:clubId/memory" element={<KnowledgeBase />} />
            <Route path="/clubs/:clubId/directory" element={<Directory />} />
            <Route path="/clubs/:clubId/decisions" element={<Decisions />} />
            <Route path="/clubs/:clubId/handover" element={<HandoverCenter />} />
            <Route path="/clubs/:clubId/reports" element={<AnnualReports />} />
            <Route path="/clubs/:clubId/members" element={<Members />} />
          </Route>

          {/* Fallback */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </RouterErrorBoundary>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ToastProvider>
            <BrowserRouter>
              <AppRoutes />
            </BrowserRouter>
          </ToastProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
