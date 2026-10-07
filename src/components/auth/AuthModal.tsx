import React, { useState } from 'react';
import { UserRole } from '../../types/delivery';
import { saveTokens } from '../../services/session';

// Demo credentials exist only in development builds (the dev seed). They are never bundled for production.
const DEV = import.meta.env.DEV;
import {
  X,
  Lock,
  Mail,
  User,
  Phone,
  ShieldCheck,
  CheckCircle,
  AlertCircle,
  KeyRound,
  RefreshCw,
  LogOut,
  Building,
  Bike,
  Sparkles,
  ArrowRight,
  ExternalLink,
} from 'lucide-react';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser?: {
    id: string;
    email: string;
    fullName: string;
    role: UserRole;
    isEmailVerified: boolean;
  } | null;
  onLoginSuccess?: (userData: any, tokens: any) => void;
  onLogout?: () => void;
  /** When true the modal is the sign-in gate and cannot be dismissed. */
  required?: boolean;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  onLoginSuccess,
  onLogout,
  required = false,
}) => {
  const [activeTab, setActiveTab] = useState<'LOGIN' | 'SIGNUP' | 'FORGOT' | 'VERIFY' | 'SESSION'>('LOGIN');

  // Form states
  const [email, setEmail] = useState(DEV ? 'merchant@swiftsend.test' : '');
  const [password, setPassword] = useState(DEV ? 'SwiftSend2026!' : '');
  const [fullName, setFullName] = useState(DEV ? 'Folake Adeleke' : '');
  const [phoneNumber, setPhoneNumber] = useState(DEV ? '+234 809 111 2233' : '');
  const [role, setRole] = useState<UserRole>('CUSTOMER');
  const [businessName, setBusinessName] = useState(DEV ? 'Aura Luxe Lagos' : '');
  const [plateNumber, setPlateNumber] = useState('');
  const [driversLicenseNo, setDriversLicenseNo] = useState('');

  // Verification & Reset states
  const [verifyToken, setVerifyToken] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  // Status feedback
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [tokenPreview, setTokenPreview] = useState<any>(null);
  const [rbacTestResult, setRbacTestResult] = useState<any>(null);

  if (!isOpen) return null;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();

      if (!res.ok) {
        setErrorMessage(data.message || 'Login failed.');
        return;
      }

      setTokenPreview(data.tokens);
      setSuccessMessage('Logged in successfully!');
      if (onLoginSuccess) {
        onLoginSuccess(data.user, data.tokens);
      }
      setTimeout(() => {
        setActiveTab('SESSION');
        setSuccessMessage(null);
      }, 1000);
    } catch {
      setErrorMessage('Network connection error.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      const payload: any = {
        email,
        phoneNumber,
        password,
        fullName,
        role,
      };

      if (role === 'BUSINESS_OWNER') {
        payload.businessName = businessName;
      } else if (role === 'RIDER') {
        payload.plateNumber = plateNumber;
        payload.driversLicenseNo = driversLicenseNo;
      }

      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();

      if (!res.ok) {
        setErrorMessage(data.message || 'Signup failed.');
        return;
      }

      setTokenPreview(data.tokens);
      setSuccessMessage('Registration successful! OTP & verification token generated.');
      if (data.verificationPreview) {
        setVerifyToken(data.verificationPreview.otpCode);
      }
      if (onLoginSuccess) {
        onLoginSuccess(data.user, data.tokens);
      }
    } catch {
      setErrorMessage('Network connection error.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    // Google sign-in needs the Google Identity SDK to obtain an ID token (planned); the server verifies
    // that token and never trusts identity fields from the browser.
    setErrorMessage('Google sign-in is not enabled yet. Please use your email and password.');
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: verifyToken, email }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.message || 'Verification failed.');
      } else {
        setSuccessMessage(data.message || 'Email verified successfully!');
      }
    } catch {
      setErrorMessage('Verification request failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (data.preview) {
        setResetToken(data.preview.resetToken);
        setSuccessMessage('Reset token generated! You can now set your new password.');
      }
    } catch {
      setErrorMessage('Password reset request failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resetToken, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.message || 'Password reset failed.');
      } else {
        setSuccessMessage(data.message);
        setTimeout(() => setActiveTab('LOGIN'), 1500);
      }
    } catch {
      setErrorMessage('Password reset failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleRefreshTokenRotation = async () => {
    if (!tokenPreview?.refreshToken) return;
    setLoading(true);
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokenPreview.refreshToken }),
      });
      const data = await res.json();
      if (res.ok) {
        setTokenPreview(data.tokens);
        saveTokens(data.tokens); // the old refresh token is now revoked; keep the app session in sync
        setSuccessMessage('Refresh token rotated successfully! Old token revoked.');
      } else {
        setErrorMessage(data.message || 'Token rotation failed.');
      }
    } finally {
      setLoading(false);
    }
  };

  const testRbacEndpoint = async (endpoint: string) => {
    if (!tokenPreview?.accessToken) {
      setErrorMessage('Please log in first to generate an Authorization Bearer token.');
      return;
    }
    setLoading(true);
    setRbacTestResult(null);
    try {
      const res = await fetch(endpoint, {
        headers: {
          Authorization: `Bearer ${tokenPreview.accessToken}`,
        },
      });
      const data = await res.json();
      setRbacTestResult({
        endpoint,
        status: res.status,
        statusText: res.statusText,
        data,
      });
    } catch {
      setErrorMessage('RBAC test request failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md overflow-y-auto">
      <div className="relative w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl my-8 overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 p-6 bg-slate-950">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">SwiftSend Authentication Engine</h2>
              <p className="text-xs text-slate-400">
                JWT · Scrypt Hashes · RBAC · Refresh Token Rotation · Google SSO
              </p>
            </div>
          </div>
          {!required && (
            <button
              onClick={onClose}
              className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-slate-800 bg-slate-950/60 px-6 gap-2 text-xs font-semibold overflow-x-auto">
          {[
            { id: 'LOGIN', label: 'Sign In' },
            { id: 'SIGNUP', label: 'Create Account' },
            { id: 'SESSION', label: 'Active Session & RBAC' },
            { id: 'VERIFY', label: 'Email Verify' },
            { id: 'FORGOT', label: 'Password Reset' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => {
                setActiveTab(tab.id as any);
                setErrorMessage(null);
                setSuccessMessage(null);
              }}
              className={`py-3 px-3 border-b-2 transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? 'border-emerald-500 text-emerald-400'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Feedback Alerts */}
        <div className="px-6 pt-4 space-y-2">
          {errorMessage && (
            <div className="flex items-center gap-2 rounded-lg bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}
          {successMessage && (
            <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-300">
              <CheckCircle className="h-4 w-4 shrink-0" />
              <span>{successMessage}</span>
            </div>
          )}
        </div>

        {/* Tab Body */}
        <div className="p-6 text-xs text-slate-300 space-y-5">
          {/* TAB 1: LOGIN */}
          {activeTab === 'LOGIN' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Email Address</label>
                <div className="relative">
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="merchant@swiftsend.ng"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-10 pr-4 py-2.5 text-white focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-medium">Password</label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500" />
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-10 pr-4 py-2.5 text-white focus:border-emerald-500 focus:outline-none font-mono"
                  />
                </div>
              </div>

              {/* Demo Accounts Quick-Select (development builds only) */}
              {DEV && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-400 block">Quick Demo Credentials:</span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEmail('merchant@swiftsend.test');
                      setPassword('SwiftSend2026!');
                    }}
                    className="rounded bg-slate-800 px-2 py-1 text-[11px] text-emerald-400 hover:bg-slate-700"
                  >
                    Merchant (Folake Adeleke)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEmail('tunde.adeyemi@swiftsend.test');
                      setPassword('SwiftSend2026!');
                    }}
                    className="rounded bg-slate-800 px-2 py-1 text-[11px] text-sky-400 hover:bg-slate-700"
                  >
                    Rider (Tunde Adeyemi)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEmail('ops@swiftsend.test');
                      setPassword('SwiftSendAdmin2026!');
                    }}
                    className="rounded bg-slate-800 px-2 py-1 text-[11px] text-amber-400 hover:bg-slate-700"
                  >
                    Super Admin (Emeka Nnamani)
                  </button>
                </div>
              </div>
              )}

              <div className="pt-2 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setActiveTab('FORGOT')}
                  className="text-emerald-400 hover:underline text-[11px]"
                >
                  Forgot password?
                </button>
                <div className="flex gap-2">
                  {import.meta.env.VITE_GOOGLE_CLIENT_ID && (
                    <button
                      type="button"
                      onClick={handleGoogleLogin}
                      disabled={loading}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-white font-medium hover:bg-slate-700 transition-colors"
                    >
                      Google SSO
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={loading}
                    className="rounded-lg bg-emerald-500 px-5 py-2 text-slate-950 font-bold hover:bg-emerald-400 transition-colors"
                  >
                    {loading ? 'Authenticating...' : 'Sign In'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* TAB 2: SIGNUP */}
          {activeTab === 'SIGNUP' && (
            <form onSubmit={handleSignup} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-slate-400 mb-1 font-medium">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-medium">Email Address</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-slate-400 mb-1 font-medium">Nigerian Phone (+234)</label>
                  <input
                    type="tel"
                    required
                    value={phoneNumber}
                    onChange={(e) => setPhoneNumber(e.target.value)}
                    placeholder="+234 802 341 8920"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white font-mono focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-medium">Password (8+ chars, A-Z, 0-9, symbol)</label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Min 8 chars: upper, lower, number, symbol"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white font-mono focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-medium">Platform Role</label>
                <div className="grid grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={() => setRole('CUSTOMER')}
                    className={`flex items-center gap-2 rounded-xl border p-3 text-left transition-colors ${
                      role === 'CUSTOMER'
                        ? 'border-emerald-500 bg-emerald-500/10 text-white'
                        : 'border-slate-800 bg-slate-950 text-slate-400'
                    }`}
                  >
                    <User className="h-4 w-4 text-amber-400" />
                    <div>
                      <div className="font-bold">Individual</div>
                      <div className="text-[10px] text-slate-400">Send parcels for yourself</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRole('BUSINESS_OWNER')}
                    className={`flex items-center gap-2 rounded-xl border p-3 text-left transition-colors ${
                      role === 'BUSINESS_OWNER'
                        ? 'border-emerald-500 bg-emerald-500/10 text-white'
                        : 'border-slate-800 bg-slate-950 text-slate-400'
                    }`}
                  >
                    <Building className="h-4 w-4 text-emerald-400" />
                    <div>
                      <div className="font-bold">Merchant Business</div>
                      <div className="text-[10px] text-slate-400">Book deliveries & manage escrow</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRole('RIDER')}
                    className={`flex items-center gap-2 rounded-xl border p-3 text-left transition-colors ${
                      role === 'RIDER'
                        ? 'border-emerald-500 bg-emerald-500/10 text-white'
                        : 'border-slate-800 bg-slate-950 text-slate-400'
                    }`}
                  >
                    <Bike className="h-4 w-4 text-sky-400" />
                    <div>
                      <div className="font-bold">Dispatch Courier</div>
                      <div className="text-[10px] text-slate-400">Receive orders & 85% payouts</div>
                    </div>
                  </button>
                </div>
              </div>

              {role === 'BUSINESS_OWNER' && (
                <div>
                  <label className="block text-slate-400 mb-1 font-medium">Business / Brand Name</label>
                  <input
                    type="text"
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    placeholder="e.g. Aura Luxe Lagos"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white focus:outline-none"
                  />
                </div>
              )}

              {role === 'RIDER' && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-slate-400 mb-1 font-medium">Lagos Bike Plate Number</label>
                    <input
                      type="text"
                      required
                      value={plateNumber}
                      onChange={(e) => setPlateNumber(e.target.value)}
                      placeholder="KJA-492-XA"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white font-mono focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1 font-medium">Drivers License No</label>
                    <input
                      type="text"
                      required
                      value={driversLicenseNo}
                      onChange={(e) => setDriversLicenseNo(e.target.value)}
                      placeholder="FRSC-LOS-99482"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white font-mono focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={loading}
                  className="rounded-lg bg-emerald-500 px-6 py-2.5 text-slate-950 font-bold hover:bg-emerald-400 transition-colors"
                >
                  {loading ? 'Creating Account...' : 'Create Account & Issue Tokens'}
                </button>
              </div>
            </form>
          )}

          {/* TAB 3: SESSION & RBAC */}
          {activeTab === 'SESSION' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <h3 className="text-sm font-bold text-white">Active Session & JWT Token Pair</h3>
                  <p className="text-[11px] text-slate-400">
                    Live inspection of decoded claims, rotation tokens, and RBAC endpoint guards
                  </p>
                </div>
                {onLogout && (
                  <button
                    onClick={onLogout}
                    className="flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-rose-300 hover:bg-rose-500 hover:text-white transition-colors"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Revoke & Logout</span>
                  </button>
                )}
              </div>

              {tokenPreview ? (
                <div className="space-y-3">
                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] space-y-1">
                    <div className="text-emerald-400 font-bold">Access Token (Expires in {tokenPreview.expiresIn}s):</div>
                    <div className="break-all text-slate-300 bg-slate-900 p-2 rounded border border-slate-800">
                      {tokenPreview.accessToken}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-sky-400 font-bold">Refresh Token (Rotating Session):</span>
                      <button
                        onClick={handleRefreshTokenRotation}
                        disabled={loading}
                        className="flex items-center gap-1 rounded bg-sky-500/10 border border-sky-500/30 px-2 py-0.5 text-sky-300 hover:bg-sky-500 hover:text-slate-950"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>Rotate Token</span>
                      </button>
                    </div>
                    <div className="break-all text-slate-300 bg-slate-900 p-2 rounded border border-slate-800">
                      {tokenPreview.refreshToken}
                    </div>
                  </div>

                  {/* RBAC Verification Tester */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 space-y-3">
                    <span className="font-semibold text-white block">Test Role-Based Access Control (RBAC):</span>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => testRbacEndpoint('/api/auth/me')}
                        className="rounded-lg bg-slate-800 px-3 py-1.5 text-slate-300 hover:bg-slate-700"
                      >
                        GET /api/auth/me (Any Authenticated)
                      </button>
                      <button
                        onClick={() => testRbacEndpoint('/api/auth/admin-only')}
                        className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-1.5 text-amber-300 hover:bg-amber-500 hover:text-slate-950"
                      >
                        GET /api/auth/admin-only (Admins Only)
                      </button>
                      <button
                        onClick={() => testRbacEndpoint('/api/auth/rider-only')}
                        className="rounded-lg bg-sky-500/10 border border-sky-500/30 px-3 py-1.5 text-sky-300 hover:bg-sky-500 hover:text-slate-950"
                      >
                        GET /api/auth/rider-only (Riders Only)
                      </button>
                    </div>

                    {rbacTestResult && (
                      <div className="mt-3 rounded-lg bg-slate-900 p-3 border border-slate-800 font-mono text-[11px] space-y-1">
                        <div className="flex justify-between">
                          <span>Endpoint: {rbacTestResult.endpoint}</span>
                          <span
                            className={
                              rbacTestResult.status === 200 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'
                            }
                          >
                            HTTP {rbacTestResult.status} {rbacTestResult.statusText}
                          </span>
                        </div>
                        <pre className="text-slate-400 overflow-x-auto text-[10px]">
                          {JSON.stringify(rbacTestResult.data, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="py-8 text-center text-slate-500">
                  No active session tokens. Please Sign In or Create an Account first.
                </div>
              )}
            </div>
          )}

          {/* TAB 4: VERIFY EMAIL */}
          {activeTab === 'VERIFY' && (
            <form onSubmit={handleVerifyEmail} className="space-y-4">
              <p className="text-slate-400">
                Enter the 6-digit OTP or verification token sent to your email to verify your merchant identity.
              </p>
              <div>
                <label className="block text-slate-400 mb-1 font-medium">Verification Token or 6-Digit Code</label>
                <input
                  type="text"
                  required
                  value={verifyToken}
                  onChange={(e) => setVerifyToken(e.target.value)}
                  placeholder="e.g. 749210 or 64-char token"
                  className="w-full text-center font-mono text-lg font-bold rounded-xl border border-slate-700 bg-slate-950 py-3 text-white focus:outline-none"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={loading || !verifyToken}
                  className="rounded-lg bg-emerald-500 px-6 py-2.5 text-slate-950 font-bold hover:bg-emerald-400 transition-colors disabled:opacity-50"
                >
                  {loading ? 'Verifying...' : 'Verify Email Address'}
                </button>
              </div>
            </form>
          )}

          {/* TAB 5: FORGOT & RESET PASSWORD */}
          {activeTab === 'FORGOT' && (
            <div className="space-y-6">
              {/* Step 1: Request Link */}
              <form onSubmit={handleForgotPassword} className="space-y-3">
                <h4 className="font-semibold text-white">Step 1: Request Password Reset Token</h4>
                <div>
                  <label className="block text-slate-400 mb-1">Account Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="rounded-lg bg-slate-800 px-4 py-2 text-white font-medium hover:bg-slate-700"
                >
                  Dispatch Reset Link
                </button>
              </form>

              {/* Step 2: Apply Reset Token */}
              {resetToken && (
                <form onSubmit={handleResetPassword} className="space-y-3 border-t border-slate-800 pt-4">
                  <h4 className="font-semibold text-emerald-400">Step 2: Enter New Password</h4>
                  <div>
                    <label className="block text-slate-400 mb-1">Reset Token</label>
                    <input
                      type="text"
                      required
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      className="w-full font-mono text-xs rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">New Strong Password</label>
                    <input
                      type="password"
                      required
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="NewSwift2026!"
                      className="w-full font-mono rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-white focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading || !newPassword}
                    className="rounded-lg bg-emerald-500 px-5 py-2 text-slate-950 font-bold hover:bg-emerald-400"
                  >
                    Confirm Password Reset
                  </button>
                </form>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 p-4 bg-slate-950 text-[11px] text-slate-500">
          <span>OWASP Compliant · Timing-Safe Verification · Token Revocation Guards</span>
          {!required && (
            <button
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1 text-slate-300 hover:bg-slate-800"
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
