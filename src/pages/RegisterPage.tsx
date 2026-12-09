import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  MailCheck,
  ShieldAlert,
  User,
  UserPlus,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  clearPendingAuthReturnTo,
  readPendingAuthReturnTo,
  resolvePostAuthDestination,
  savePendingAuthReturnTo,
} from '../../shared/authRedirect.ts';
import { isValidBangladeshPhone } from '../../shared/bangladeshLocations.ts';
import { validateCustomerRegistrationInput } from '../../shared/security.ts';
import { useAppDispatch, useAppSelector } from '../app/hooks.ts';
import { AuthSplitShell } from '../components/auth/AuthSplitShell.tsx';
import { SocialAuthIcon } from '../components/auth/SocialAuthIcon.tsx';
import {
  fetchCurrentUser,
  setAuthSession,
} from '../features/auth/authSlice.ts';
import { mergeGuestCartOnLogin } from '../features/cart/cartSlice.ts';
import { pushToast } from '../features/toast/toastSlice.ts';
import { mergeGuestWishlistOnLogin } from '../features/wishlist/wishlistSlice.ts';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import { launchOAuthFlow } from '../lib/oauthPopup.ts';
import type { AuthUser, StoreSettings } from '../types/domain.ts';

interface RegisterPageProps {
  storeSettings?: StoreSettings | null;
}

type FieldErrors = {
  name?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
};

export function RegisterPage({ storeSettings }: RegisterPageProps) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, initialized: authInitialized } = useAppSelector((s) => s.auth);

  const brandName = storeSettings?.storeName?.trim() || 'NOVARA COMMERCE';

  const locationState = location.state as { from?: string } | null;
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const queryRedirect = searchParams.get('redirect') || searchParams.get('returnTo');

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

  // Redirect already authenticated users back to intended destination (or '/')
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

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<'google' | 'facebook' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const [verificationPendingEmail, setVerificationPendingEmail] = useState<string | null>(null);
  const [verificationPendingNotice, setVerificationPendingNotice] = useState('');
  const [resendingEmail, setResendingEmail] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  const completingAuthRef = useRef(false);
  const oauthHandlingRef = useRef(false);
  const popupWatchTimerRef = useRef<number | null>(null);
  const activePopupRef = useRef<Window | null>(null);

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
              message: `Welcome to ${brandName}!`,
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

  const navigateToSignIn = () => {
    savePendingAuthReturnTo(intendedDestination);
    navigate('/login', {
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

    const check = validateCustomerRegistrationInput(
      {
        name,
        email,
        password,
        confirmPassword,
        termsAccepted: true,
      },
      isValidBangladeshPhone,
      undefined,
      { requirePhone: false, requireTermsCheckbox: false }
    );

    if (!check.valid) {
      setFieldErrors({
        name: check.errors.name,
        email: check.errors.email,
        password: check.errors.password,
        confirmPassword: check.errors.confirmPassword,
      });
      setError(Object.values(check.errors).find(Boolean) || 'Please review the highlighted fields.');
      return;
    }

    completingAuthRef.current = true;
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        token?: string;
        user: AuthUser;
        requiresEmailVerification?: boolean;
        verificationEmailSent?: boolean;
        message?: string;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          password,
          confirmPassword,
          termsAccepted: true,
        }),
      });

      if (res.requiresEmailVerification || !res.token) {
        setVerificationPendingEmail(res.user.email);
        setVerificationPendingNotice(
          res.message ||
            'Please check your inbox and click the verification link before signing in.'
        );
        setResendCooldown(60);
        dispatch(
          pushToast({
            variant: 'info',
            message: res.message || 'Account created. Please verify your email address.',
          })
        );
        return;
      }

      setAuthToken(res.token);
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
          message: res.verificationEmailSent
            ? `Welcome to ${brandName}! Check your inbox to verify your email.`
            : `Welcome to ${brandName}, ${res.user.name}!`,
        })
      );
      navigate(intendedDestination, { replace: true });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to create your account right now.';
      setError(message);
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
      seoTitle={`Create Account – ${brandName}`}
      seoDescription={`Create your ${brandName} customer account for fast, secure shopping, order tracking, and exclusive deals.`}
      headerPromptText="Already have an account?"
      headerActionLabel="Sign In"
      onHeaderAction={navigateToSignIn}
      heroBadgeText="Secure & Trusted"
      heroHeadingLead="Create Your"
      heroHeadingHighlight="Account"
      heroHeadingTail="Today!"
      heroSubtitle={`Join ${brandName} and enjoy a smarter, faster and more enjoyable shopping experience.`}
      heroBenefits={[
        { icon: 'zap', label: 'Fast & Secure Shopping' },
        { icon: 'percent', label: 'Exclusive Deals & Discounts' },
        { icon: 'headset', label: '24/7 Customer Support' },
      ]}
    >
      <div className="flex flex-col items-center text-center mb-5">
        <h1 className="font-display text-2xl sm:text-[26px] font-extrabold text-slate-900 tracking-tight">
          {verificationPendingEmail ? 'Verify Your Email' : 'Create Account'}
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-1">
          {verificationPendingEmail
            ? 'Confirm your email address to activate your account'
            : 'Sign up to start your shopping journey'}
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
              onClick={navigateToSignIn}
              className="w-full py-2.5 px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors"
            >
              Sign In
            </button>
          </div>
        </div>
      ) : (
        <>
          <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
            <div>
              <label htmlFor="register-full-name" className="sr-only">
                Full Name
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="register-full-name"
                  name="name"
                  type="text"
                  autoComplete="name"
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
              <label htmlFor="register-email" className="sr-only">
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="register-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) {
                      setFieldErrors((f) => ({ ...f, email: undefined }));
                    }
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

            <div>
              <label htmlFor="register-password" className="sr-only">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="register-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={12}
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
                <p className="mt-1 text-[11px] font-medium text-red-600">{fieldErrors.password}</p>
              )}
            </div>

            <div>
              <label htmlFor="register-confirm-password" className="sr-only">
                Confirm Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="register-confirm-password"
                  name="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (fieldErrors.confirmPassword) {
                      setFieldErrors((f) => ({ ...f, confirmPassword: undefined }));
                    }
                  }}
                  placeholder="Confirm Password"
                  aria-invalid={Boolean(fieldErrors.confirmPassword)}
                  className={`w-full pl-10 pr-10 py-2.5 rounded-xl border text-sm bg-slate-50/40 focus:bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600/25 transition-all ${
                    fieldErrors.confirmPassword
                      ? 'border-red-400 focus:border-red-500'
                      : 'border-slate-200 focus:border-[#16A34A]'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((v) => !v)}
                  aria-label={
                    showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                  }
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A]"
                >
                  {showConfirmPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
              {fieldErrors.confirmPassword && (
                <p className="mt-1 text-[11px] font-medium text-red-600">
                  {fieldErrors.confirmPassword}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting || oauthLoading !== null}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-[#22C55E] to-[#16A34A] hover:from-[#16A34A] hover:to-[#15803D] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(22,163,74,0.28)] transition-all disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#16A34A]"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Creating Account...</span>
                </>
              ) : (
                <>
                  <UserPlus className="w-4 h-4" />
                  <span>Create Account</span>
                </>
              )}
            </button>
          </form>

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

          <p className="mt-5 text-center text-[11px] leading-relaxed text-slate-500">
            By creating an account, you agree to our{' '}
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
        </>
      )}
    </AuthSplitShell>
  );
}
