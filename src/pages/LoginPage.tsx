import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  Mail,
  MailCheck,
  ShieldAlert,
  User,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  clearPendingAuthReturnTo,
  readPendingAuthReturnTo,
  resolvePostAuthDestination,
  savePendingAuthReturnTo,
} from '../../shared/authRedirect.ts';
import { validatePasswordAgainstPolicy } from '../../shared/security.ts';
import { AuthSplitShell } from '../components/auth/AuthSplitShell.tsx';
import { SocialAuthIcon } from '../components/auth/SocialAuthIcon.tsx';
import { useAppDispatch, useAppSelector } from '../app/hooks.ts';
import { fetchCurrentUser, setAuthSession } from '../features/auth/authSlice.ts';
import { mergeGuestCartOnLogin } from '../features/cart/cartSlice.ts';
import { pushToast } from '../features/toast/toastSlice.ts';
import { mergeGuestWishlistOnLogin } from '../features/wishlist/wishlistSlice.ts';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import { launchOAuthFlow, readOAuthErrorFromSearch } from '../lib/oauthPopup.ts';
import type { AuthUser, StoreSettings } from '../types/domain.ts';

interface ProviderStatus {
  googleConfigured: boolean;
  facebookConfigured: boolean;
  needsSuperAdminBootstrap: boolean;
}

interface LoginPageProps {
  storeSettings?: StoreSettings | null;
}

type LoginViewMode = 'login' | 'reset' | 'bootstrap';

export function LoginPage({ storeSettings }: LoginPageProps) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, initialized: authInitialized } = useAppSelector((s) => s.auth);

  const brandName = storeSettings?.storeName?.trim() || 'NOVARA COMMERCE';
  const locationState = location.state as { from?: string } | null;
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const queryRedirect = searchParams.get('redirect') || searchParams.get('returnTo');
  const requestedModeParam = searchParams.get('mode');

  const intendedDestination = useMemo(() => {
    return resolvePostAuthDestination({
      stateFrom: locationState?.from,
      queryRedirect,
      sessionStored: readPendingAuthReturnTo(),
      fallback: '/',
    });
  }, [locationState?.from, queryRedirect]);

  useEffect(() => {
    const incoming = locationState?.from || queryRedirect;
    if (incoming) {
      savePendingAuthReturnTo(incoming);
    }
  }, [locationState?.from, queryRedirect]);

  useEffect(() => {
    if (
      authInitialized &&
      user &&
      !completingAuthRef.current &&
      !oauthHandlingRef.current
    ) {
      clearPendingAuthReturnTo();
      navigate(intendedDestination, { replace: true });
    }
  }, [authInitialized, user, intendedDestination, navigate]);

  const [mode, setMode] = useState<LoginViewMode>(
    requestedModeParam === 'reset' ? 'reset' : 'login'
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<'google' | 'facebook' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
  }>({});

  const [verificationPendingEmail, setVerificationPendingEmail] = useState<string | null>(null);
  const [verificationPendingNotice, setVerificationPendingNotice] = useState('');
  const [resendingEmail, setResendingEmail] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resetSentNotice, setResetSentNotice] = useState<string | null>(null);

  const [providers, setProviders] = useState<ProviderStatus>({
    googleConfigured: false,
    facebookConfigured: false,
    needsSuperAdminBootstrap: false,
  });

  const completingAuthRef = useRef(false);
  const oauthHandlingRef = useRef(false);
  const popupWatchTimerRef = useRef<number | null>(null);
  const activePopupRef = useRef<Window | null>(null);

  useEffect(() => {
    setMode(requestedModeParam === 'reset' ? 'reset' : 'login');
    const oauthErr = readOAuthErrorFromSearch(location.search);
    setError(oauthErr);
    setFieldErrors({});
    setResetSentNotice(null);
  }, [location.search, requestedModeParam]);

  useEffect(() => {
    apiRequest<ProviderStatus>('/api/auth/providers')
      .then(setProviders)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    const clearPopupWatcher = () => {
      if (popupWatchTimerRef.current !== null) {
        window.clearInterval(popupWatchTimerRef.current);
        popupWatchTimerRef.current = null;
      }
    };

    const handleOAuthPayload = async (payload: {
      type?: string;
      token?: string;
      error?: string;
    }) => {
      if (!payload || typeof payload.type !== 'string') return;

      if (payload.type === 'NOVARA_OAUTH_ERROR') {
        clearPopupWatcher();
        setOauthLoading(null);
        setError(payload.error || 'Social sign-in was cancelled or could not be completed.');
        return;
      }

      if (payload.type === 'NOVARA_OAUTH_SUCCESS' && !oauthHandlingRef.current) {
        oauthHandlingRef.current = true;
        clearPopupWatcher();
        try {
          if (payload.token) {
            setAuthToken(payload.token);
          }
          const loadedUser = await dispatch(fetchCurrentUser()).unwrap();
          await Promise.all([
            dispatch(mergeGuestCartOnLogin(loadedUser.id)),
            dispatch(mergeGuestWishlistOnLogin()),
          ]);
          clearPendingAuthReturnTo();
          setOauthLoading(null);
          dispatch(
            pushToast({
              variant: 'success',
              message: `Signed in to ${brandName}!`,
            })
          );
          navigate(intendedDestination, { replace: true });
        } catch (err) {
          setOauthLoading(null);
          setError(
            err instanceof Error
              ? err.message
              : 'Account verification failed after social login. Please try again.'
          );
        } finally {
          oauthHandlingRef.current = false;
        }
      }
    };

    const onWindowMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      void handleOAuthPayload(event.data || {});
    };

    window.addEventListener('message', onWindowMessage);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel('novara_oauth_channel');
        channel.onmessage = (event) => {
          void handleOAuthPayload(event.data || {});
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      clearPopupWatcher();
      window.removeEventListener('message', onWindowMessage);
      channel?.close();
    };
  }, [brandName, dispatch, intendedDestination, navigate]);

  const navigateToRegister = () => {
    savePendingAuthReturnTo(intendedDestination);
    navigate('/register', {
      state: intendedDestination !== '/' ? { from: intendedDestination } : undefined,
    });
  };

  const handleResendVerification = async () => {
    const targetEmail = (verificationPendingEmail || email).trim().toLowerCase();
    if (!targetEmail || resendCooldown > 0) return;
    setResendingEmail(true);
    setError(null);
    try {
      const res = await apiRequest<{ message: string; cooldownSeconds?: number; delivered?: boolean }>(
        '/api/auth/verify-email/resend',
        {
          method: 'POST',
          body: JSON.stringify({ email: targetEmail }),
        }
      );
      setResendCooldown(res.cooldownSeconds || 60);
      setVerificationPendingNotice(res.message);
      dispatch(
        pushToast({
          variant: res.delivered === false ? 'info' : 'success',
          message: res.message,
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resend verification email.');
    } finally {
      setResendingEmail(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    setResetSentNotice(null);

    const normalizedEmail = email.trim().toLowerCase();
    const nextErrors: { name?: string; email?: string; password?: string } = {};

    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      nextErrors.email = 'Please enter a valid email address.';
    }

    if (mode === 'bootstrap' && name.trim().length < 2) {
      nextErrors.name = 'Please enter your full name.';
    }

    if (mode === 'login' && !password) {
      nextErrors.password = 'Please enter your password.';
    } else if (mode === 'bootstrap') {
      const policyCheck = validatePasswordAgainstPolicy(password);
      if (!policyCheck.valid) {
        nextErrors.password = policyCheck.message || 'Password does not meet security policy.';
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setError(Object.values(nextErrors).find(Boolean) || 'Please check the highlighted fields.');
      return;
    }

    completingAuthRef.current = true;
    setSubmitting(true);
    try {
      if (mode === 'reset') {
        const res = await apiRequest<{ message: string }>('/api/auth/password-reset/request', {
          method: 'POST',
          body: JSON.stringify({ email: normalizedEmail }),
        });
        setResetSentNotice(res.message);
        dispatch(pushToast({ variant: 'info', message: res.message }));
        return;
      }

      const endpoint =
        mode === 'bootstrap' ? '/api/auth/bootstrap-admin' : '/api/auth/login';
      const body =
        mode === 'bootstrap'
          ? {
              name: name.trim(),
              email: normalizedEmail,
              phone: phone.trim() || undefined,
              password,
            }
          : {
              email: normalizedEmail,
              password,
              rememberMe,
            };

      const res = await apiRequest<{ token: string; user: AuthUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });

      if (res.token) {
        setAuthToken(res.token);
      }
      const [, wishlistAction] = await Promise.all([
        dispatch(mergeGuestCartOnLogin(res.user.id)),
        dispatch(mergeGuestWishlistOnLogin()),
      ]);
      const finalUser =
        mergeGuestWishlistOnLogin.fulfilled.match(wishlistAction) && wishlistAction.payload.merged
          ? { ...res.user, wishlist: wishlistAction.payload.wishlist }
          : res.user;
      dispatch(setAuthSession({ user: finalUser, token: res.token }));
      clearPendingAuthReturnTo();
      dispatch(
        pushToast({
          variant: 'success',
          message:
            mode === 'bootstrap'
              ? 'Super Admin account initialized.'
              : `Welcome back, ${res.user.name}!`,
        })
      );
      navigate(intendedDestination, { replace: true });
    } catch (err) {
      const apiErr = err as Error & { code?: string };
      if (apiErr.code === 'EMAIL_UNVERIFIED') {
        setVerificationPendingEmail(normalizedEmail);
        setVerificationPendingNotice(apiErr.message);
      }
      setError(apiErr.message || 'Sign in failed. Please check your credentials.');
    } finally {
      completingAuthRef.current = false;
      setSubmitting(false);
    }
  };

  const handleOAuthPopup = async (provider: 'google' | 'facebook') => {
    setError(null);
    setOauthLoading(provider);
    if (popupWatchTimerRef.current !== null) {
      window.clearInterval(popupWatchTimerRef.current);
      popupWatchTimerRef.current = null;
    }

    try {
      const outcome = await launchOAuthFlow({
        provider,
        openerOrigin: window.location.origin,
        returnTo: intendedDestination,
        onPopupOpened: (popup) => {
          activePopupRef.current = popup as unknown as Window;
        },
      });

      if (outcome.status === 'redirecting') {
        return;
      }

      popupWatchTimerRef.current = window.setInterval(() => {
        if (activePopupRef.current && activePopupRef.current.closed) {
          if (popupWatchTimerRef.current !== null) {
            window.clearInterval(popupWatchTimerRef.current);
            popupWatchTimerRef.current = null;
          }
          setOauthLoading((current) => (current === provider ? null : current));
        }
      }, 500);
    } catch (err) {
      setOauthLoading(null);
      setError(
        err instanceof Error
          ? err.message
          : `${provider === 'google' ? 'Google' : 'Facebook'} sign-in is unavailable in this environment.`
      );
    }
  };

  return (
    <AuthSplitShell
      storeSettings={storeSettings}
      seoTitle={`Sign In – ${brandName}`}
      seoDescription={`Sign in to your ${brandName} customer account to track orders, manage delivery addresses, and check out faster.`}
      headerPromptText={`New to ${brandName}?`}
      headerActionLabel="Create Account"
      onHeaderAction={navigateToRegister}
      heroBadgeText="Secure & Trusted"
      heroHeadingLead="Welcome Back to"
      heroHeadingHighlight="Your Account!"
      heroSubtitle={`Sign in to ${brandName} to manage orders, saved Bangladesh delivery addresses, and personalized deals.`}
      heroBenefits={[
        { icon: 'zap', label: 'Fast & Secure Checkout' },
        { icon: 'percent', label: 'Exclusive Member Offers' },
        { icon: 'headset', label: '24/7 Customer Support' },
      ]}
    >
      <div className="flex flex-col items-center text-center mb-5">
        <h1 className="font-display text-2xl sm:text-[26px] font-extrabold text-slate-900 tracking-tight">
          {verificationPendingEmail
            ? 'Verify Your Email'
            : mode === 'reset'
            ? 'Reset Password'
            : mode === 'bootstrap'
            ? 'Initialize Super Admin'
            : 'Sign In'}
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-1">
          {verificationPendingEmail
            ? 'Confirm your email address before signing in'
            : mode === 'reset'
            ? 'Enter your email address to receive a password reset link'
            : mode === 'bootstrap'
            ? 'Claim your initial administrator account'
            : 'Sign in to continue your shopping journey'}
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2"
        >
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {resetSentNotice && (
        <div
          role="status"
          className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-start gap-2"
        >
          <MailCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#16A34A]" />
          <span>{resetSentNotice}</span>
        </div>
      )}

      {verificationPendingEmail ? (
        <div className="space-y-4 py-2 text-center">
          <div className="w-12 h-12 rounded-full bg-emerald-50 border border-emerald-200 text-[#16A34A] flex items-center justify-center mx-auto">
            <MailCheck className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-bold text-slate-900">{verificationPendingEmail}</p>
            <p className="text-xs text-slate-600 leading-relaxed">{verificationPendingNotice}</p>
          </div>
          <div className="flex flex-col gap-2.5 pt-2">
            <button
              type="button"
              disabled={resendingEmail || resendCooldown > 0}
              onClick={handleResendVerification}
              className="w-full py-2.5 px-4 rounded-xl bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
            >
              {resendingEmail && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {resendCooldown > 0
                  ? `Resend Verification Email (${resendCooldown}s)`
                  : 'Resend Verification Email'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setVerificationPendingEmail(null);
                setError(null);
              }}
              className="w-full py-2.5 px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
            >
              Back to Sign In
            </button>
          </div>
        </div>
      ) : (
        <>
          <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
            {mode === 'bootstrap' && (
              <>
                <div>
                  <label htmlFor="login-bootstrap-name" className="sr-only">
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-bootstrap-name"
                      name="name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        if (fieldErrors.name) setFieldErrors((f) => ({ ...f, name: undefined }));
                      }}
                      placeholder="Full Name"
                      aria-invalid={Boolean(fieldErrors.name)}
                      className={`w-full pl-10 pr-3.5 py-2.5 rounded-xl border text-sm bg-slate-50/40 focus:bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/25 transition-all ${
                        fieldErrors.name
                          ? 'border-red-400 focus:border-red-500'
                          : 'border-slate-200 focus:border-[#16A34A]'
                      }`}
                    />
                  </div>
                  {fieldErrors.name && (
                    <p className="mt-1 text-[11px] font-medium text-red-600">{fieldErrors.name}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="login-bootstrap-phone" className="sr-only">
                    Mobile Number (optional)
                  </label>
                  <input
                    id="login-bootstrap-phone"
                    name="phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="Mobile Number (optional)"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 focus:border-[#16A34A] text-sm bg-slate-50/40 focus:bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/25 transition-all"
                  />
                </div>
              </>
            )}

            <div>
              <label htmlFor="login-email" className="sr-only">
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) setFieldErrors((f) => ({ ...f, email: undefined }));
                  }}
                  placeholder="Email Address"
                  aria-invalid={Boolean(fieldErrors.email)}
                  className={`w-full pl-10 pr-3.5 py-2.5 rounded-xl border text-sm bg-slate-50/40 focus:bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/25 transition-all ${
                    fieldErrors.email
                      ? 'border-red-400 focus:border-red-500'
                      : 'border-slate-200 focus:border-[#16A34A]'
                  }`}
                />
              </div>
              {fieldErrors.email && (
                <p className="mt-1 text-[11px] font-medium text-red-600">{fieldErrors.email}</p>
              )}
            </div>

            {mode !== 'reset' && (
              <div>
                <label htmlFor="login-password" className="sr-only">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password) {
                        setFieldErrors((f) => ({ ...f, password: undefined }));
                      }
                    }}
                    placeholder="Password"
                    aria-invalid={Boolean(fieldErrors.password)}
                    className={`w-full pl-10 pr-10 py-2.5 rounded-xl border text-sm bg-slate-50/40 focus:bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/25 transition-all ${
                      fieldErrors.password
                        ? 'border-red-400 focus:border-red-500'
                        : 'border-slate-200 focus:border-[#16A34A]'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A]"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p className="mt-1 text-[11px] font-medium text-red-600">
                    {fieldErrors.password}
                  </p>
                )}
              </div>
            )}

            {mode === 'login' && (
              <div className="flex items-center justify-between gap-2 text-xs">
                <label className="inline-flex items-center gap-2 text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="rounded border-slate-300 text-[#16A34A] focus:ring-[#16A34A]"
                  />
                  <span>Remember me</span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setMode('reset');
                    setError(null);
                    setFieldErrors({});
                    setResetSentNotice(null);
                  }}
                  className="text-[#16A34A] hover:underline font-semibold"
                >
                  Forgot password?
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || oauthLoading !== null}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-[#22C55E] to-[#16A34A] hover:from-[#16A34A] hover:to-[#15803D] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(22,163,74,0.28)] transition-all disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#16A34A]"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    {mode === 'reset'
                      ? 'Sending Reset Link...'
                      : mode === 'bootstrap'
                      ? 'Initializing...'
                      : 'Signing In...'}
                  </span>
                </>
              ) : (
                <>
                  {mode === 'reset' ? (
                    <KeyRound className="w-4 h-4" />
                  ) : (
                    <LogIn className="w-4 h-4" />
                  )}
                  <span>
                    {mode === 'reset'
                      ? 'Send Reset Link'
                      : mode === 'bootstrap'
                      ? 'Claim Super Admin Account'
                      : 'Sign In'}
                  </span>
                </>
              )}
            </button>
          </form>

          {mode !== 'login' && (
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
                setFieldErrors({});
                setResetSentNotice(null);
              }}
              className="mt-3 w-full py-2.5 px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
            >
              Back to Sign In
            </button>
          )}

          {mode === 'login' && (
            <>
              <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
                <div className="flex-1 h-px bg-slate-200" />
                <span className="font-medium text-slate-500">or continue with</span>
                <div className="flex-1 h-px bg-slate-200" />
              </div>

              <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={submitting || oauthLoading !== null}
                  onClick={() => handleOAuthPopup('google')}
                  className="flex items-center justify-center gap-1.5 py-2.5 px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-emerald-50/50 hover:border-emerald-300 text-xs font-semibold text-slate-700 whitespace-nowrap transition-colors disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A]"
                >
                  {oauthLoading === 'google' ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#16A34A] shrink-0" />
                  ) : (
                    <SocialAuthIcon provider="google" />
                  )}
                  <span>Continue with Google</span>
                </button>

                <button
                  type="button"
                  disabled={submitting || oauthLoading !== null}
                  onClick={() => handleOAuthPopup('facebook')}
                  className="flex items-center justify-center gap-1.5 py-2.5 px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-emerald-50/50 hover:border-emerald-300 text-xs font-semibold text-slate-700 whitespace-nowrap transition-colors disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A]"
                >
                  {oauthLoading === 'facebook' ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#1877F2] shrink-0" />
                  ) : (
                    <SocialAuthIcon provider="facebook" />
                  )}
                  <span>Continue with Facebook</span>
                </button>
              </div>
            </>
          )}

          <div className="mt-5 space-y-2 text-center">
            <p className="text-xs text-slate-600">
              Don&apos;t have an account?{' '}
              <button
                type="button"
                onClick={navigateToRegister}
                className="text-[#16A34A] font-bold hover:underline"
              >
                Create Account
              </button>
            </p>
            <p className="text-[11px] leading-relaxed text-slate-500">
              By signing in, you agree to our{' '}
              <Link
                to="/policies/terms"
                className="text-[#16A34A] font-semibold hover:underline whitespace-nowrap"
              >
                Terms of Service
              </Link>{' '}
              and{' '}
              <Link
                to="/policies/privacy"
                className="text-[#16A34A] font-semibold hover:underline whitespace-nowrap"
              >
                Privacy Policy
              </Link>
              .
            </p>
            {providers.needsSuperAdminBootstrap && mode === 'login' && (
              <button
                type="button"
                onClick={() => {
                  setMode('bootstrap');
                  setError(null);
                  setFieldErrors({});
                }}
                className="text-xs font-semibold text-amber-700 hover:underline pt-1"
              >
                Claim First-Run Super Admin
              </button>
            )}
          </div>
        </>
      )}
    </AuthSplitShell>
  );
}
