import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  ImagePlus,
  KeyRound,
  Loader2,
  MapPin,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Star,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { savePendingAuthReturnTo } from '../../shared/authRedirect.ts';
import { DEFAULT_BD_LOCATION, isValidBangladeshPhone } from '../../shared/bangladeshLocations.ts';
import { canCustomerCancelOrder } from '../../shared/orderStateMachine.ts';
import { validateFullName } from '../../shared/security.ts';
import { useAppDispatch, useAppSelector } from '../app/hooks.ts';
import { CustomerCouponsView } from '../components/account/CustomerCouponsView.tsx';
import { CustomerDashboardOverview } from '../components/account/CustomerDashboardOverview.tsx';
import {
  CustomerDashboardSidebar,
  type CustomerDashboardTab,
} from '../components/account/CustomerDashboardSidebar.tsx';
import { BangladeshLocationSelector } from '../components/checkout/BangladeshLocationSelector.tsx';
import { ConfirmDialog } from '../components/ui/ConfirmDialog.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { SeoHead } from '../components/ui/SeoHead.tsx';
import { UserAvatar } from '../components/ui/UserAvatar.tsx';
import { WishlistDashboardView } from '../components/wishlist/WishlistDashboardView.tsx';
import { updateUserState } from '../features/auth/authSlice.ts';
import { pushToast } from '../features/toast/toastSlice.ts';
import { apiRequest, formatBdt, setAuthToken } from '../lib/api.ts';
import type { AuthUser, MediaAsset, OrderRecord, ReviewItem, SavedAddress } from '../types/domain.ts';

interface AddressFormState {
  label: string;
  recipientName: string;
  phone: string;
  divisionCode: string;
  districtCode: string;
  upazilaCode: string;
  areaCode: string;
  houseAddress: string;
  roadStreet: string;
  landmark: string;
  deliveryInstructions: string;
  isDefault: boolean;
}

const emptyAddressForm = (name = '', phone = ''): AddressFormState => {
  return {
    label: 'Home',
    recipientName: name,
    phone,
    divisionCode: DEFAULT_BD_LOCATION.divisionCode,
    districtCode: DEFAULT_BD_LOCATION.districtCode,
    upazilaCode: DEFAULT_BD_LOCATION.upazilaCode,
    areaCode: DEFAULT_BD_LOCATION.areaCode,
    houseAddress: '',
    roadStreet: '',
    landmark: '',
    deliveryInstructions: '',
    isDefault: true,
  };
};

export function AccountPage() {
  const dispatch = useAppDispatch();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, initialized } = useAppSelector((s) => s.auth);
  const userId = user?.id || null;
  const guestWishlistIds = useAppSelector((s) => s.wishlist.guestIds);

  const pathTab = (): CustomerDashboardTab => {
    if (location.pathname.includes('/wishlist')) return 'wishlist';
    if (location.pathname.includes('/orders')) return 'orders';
    if (location.pathname.includes('/addresses')) return 'addresses';
    if (location.pathname.includes('/reviews')) return 'reviews';
    if (location.pathname.includes('/coupons')) return 'coupons';
    if (location.pathname.includes('/settings')) return 'settings';
    return 'dashboard';
  };

  const activeTab = pathTab();

  // Profile & password state
  const [profileName, setProfileName] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [profileEmail, setProfileEmail] = useState('');
  const [profileGender, setProfileGender] = useState<string>('');
  const [notifPrefs, setNotifPrefs] = useState({
    orderUpdates: true,
    promotions: true,
    backInStock: true,
  });
  const [savingProfile, setSavingProfile] = useState(false);

  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [avatarPreview, setAvatarPreview] = useState<{
    file: File;
    previewUrl: string;
    width: number;
    height: number;
  } | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  // Email & Mobile OTP Verification state
  const [resendingEmail, setResendingEmail] = useState(false);
  const [emailCooldown, setEmailCooldown] = useState(0);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);

  // Orders state
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [ordersPage, setOrdersPage] = useState(1);
  const [ordersTotalPages, setOrdersTotalPages] = useState(1);
  const [cancelTargetOrder, setCancelTargetOrder] = useState<string | null>(null);
  const [cancellingOrder, setCancellingOrder] = useState(false);

  // Addresses state
  const [addressModalOpen, setAddressModalOpen] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [addressForm, setAddressForm] = useState<AddressFormState>(emptyAddressForm());
  const [savingAddress, setSavingAddress] = useState(false);
  const [deleteAddressId, setDeleteAddressId] = useState<string | null>(null);
  const [deletingAddress, setDeletingAddress] = useState(false);

  // Reviews state
  const [myReviews, setMyReviews] = useState<ReviewItem[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [reviewsError, setReviewsError] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setProfileName(user.name);
      setProfilePhone(user.phone || '');
      setProfileEmail(user.email || '');
      setProfileGender(user.gender || '');
      setNotifPrefs({
        orderUpdates: user.notificationPreferences?.orderUpdates ?? true,
        promotions: user.notificationPreferences?.promotions ?? true,
        backInStock: user.notificationPreferences?.backInStock ?? true,
      });
    } else {
      setOrders([]);
      setMyReviews([]);
      setOrdersError(null);
      setReviewsError(null);
      setOrdersPage(1);
      setProfileName('');
      setProfilePhone('');
      setProfileEmail('');
      setProfileGender('');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setOtpRequested(false);
      setOtpCode('');
      setOtpNotice(null);
    }
  }, [
    userId,
    user?.name,
    user?.phone,
    user?.email,
    user?.gender,
    user?.notificationPreferences?.orderUpdates,
    user?.notificationPreferences?.promotions,
    user?.notificationPreferences?.backInStock,
  ]);

  useEffect(() => {
    if (emailCooldown <= 0) return;
    const t = window.setInterval(() => setEmailCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [emailCooldown]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = window.setInterval(() => setOtpCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [otpCooldown]);

  useEffect(() => {
    const previewUrl = avatarPreview?.previewUrl;
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [avatarPreview]);

  const loadOrders = useCallback(() => {
    if (!userId) return;
    setOrdersLoading(true);
    setOrdersError(null);
    apiRequest<{ orders: OrderRecord[]; totalPages: number }>(
      `/api/orders/my?page=${ordersPage}&limit=8`
    )
      .then((res) => {
        setOrders(res.orders);
        setOrdersTotalPages(Math.max(1, res.totalPages));
      })
      .catch((err) => {
        setOrdersError(err instanceof Error ? err.message : 'Unable to load your orders.');
      })
      .finally(() => setOrdersLoading(false));
  }, [userId, ordersPage]);

  const loadReviews = useCallback(() => {
    if (!userId) return;
    setReviewsLoading(true);
    setReviewsError(null);
    apiRequest<{ reviews: ReviewItem[] }>('/api/reviews/my')
      .then((res) => setMyReviews(res.reviews))
      .catch((err) => {
        setReviewsError(err instanceof Error ? err.message : 'Unable to load your reviews.');
      })
      .finally(() => setReviewsLoading(false));
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    if (activeTab === 'orders') {
      loadOrders();
    } else if (activeTab === 'reviews') {
      loadReviews();
    }
  }, [userId, activeTab, loadOrders, loadReviews]);

  // Dedicated full-bleed Wishlist Dashboard view (accessible to both guests and customers)
  if (activeTab === 'wishlist') {
    return <WishlistDashboardView />;
  }

  if (initialized && !user) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center">
        <SeoHead title="My Account" noindex />
        <div className="bg-white border border-slate-200 rounded-2xl p-8 shadow-sm">
          <UserIcon className="w-12 h-12 text-emerald-600 mx-auto mb-3" />
          <h1 className="text-2xl font-extrabold text-slate-900 mb-2">Sign in to Your Account</h1>
          <p className="text-sm text-slate-600 mb-6">
            Access your orders, Bangladesh saved delivery addresses, wishlist, and verified reviews.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                savePendingAuthReturnTo(location.pathname);
                navigate('/login', { state: { from: location.pathname } });
              }}
              className="px-6 py-2.5 rounded-xl bg-[#16A34A] hover:bg-emerald-700 text-white font-semibold text-sm transition-colors"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                savePendingAuthReturnTo(location.pathname);
                navigate('/register', { state: { from: location.pathname } });
              }}
              className="px-6 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-sm transition-colors"
            >
              Create Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-6xl mx-auto px-4 py-12">
        <div className="h-48 rounded-2xl bg-slate-100 animate-pulse" />
      </div>
    );
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const nameCheck = validateFullName(profileName);
    if (!nameCheck.valid) {
      dispatch(pushToast({ variant: 'error', message: nameCheck.message || 'Invalid full name.' }));
      return;
    }
    if (profilePhone.trim() && !isValidBangladeshPhone(profilePhone)) {
      dispatch(
        pushToast({
          variant: 'error',
          message: 'Please enter a valid Bangladesh mobile number (e.g. +880 17XXXXXXXX).',
        })
      );
      return;
    }

    setSavingProfile(true);
    try {
      const payload: Record<string, unknown> = {
        name: nameCheck.normalized,
        phone: profilePhone.trim(),
        gender: profileGender || undefined,
        notificationPreferences: notifPrefs,
      };
      if (user.authProvider === 'local' && profileEmail && profileEmail !== user.email) {
        payload.email = profileEmail;
      }

      const res = await apiRequest<{ user: AuthUser; emailReverificationRequired?: boolean }>(
        '/api/users/profile',
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }
      );
      dispatch(updateUserState({ ...user, ...res.user }));
      dispatch(
        pushToast({
          variant: 'success',
          message: res.emailReverificationRequired
            ? 'Profile updated. Please check your inbox to verify your new email address.'
            : 'Profile and preferences updated.',
        })
      );
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Unable to update profile.',
        })
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleResendVerificationEmail = async () => {
    if (emailCooldown > 0) return;
    setResendingEmail(true);
    try {
      const res = await apiRequest<{ message: string; cooldownSeconds?: number; delivered?: boolean }>(
        '/api/auth/verify-email/resend',
        { method: 'POST', body: JSON.stringify({}) }
      );
      setEmailCooldown(res.cooldownSeconds || 60);
      dispatch(
        pushToast({
          variant: res.delivered === false ? 'info' : 'success',
          message: res.message,
        })
      );
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Unable to resend verification email.',
        })
      );
    } finally {
      setResendingEmail(false);
    }
  };

  const handleSendPhoneOtp = async () => {
    const phone = profilePhone.trim();
    if (!phone || !isValidBangladeshPhone(phone)) {
      setOtpNotice('Enter a valid Bangladesh mobile number (+880 17XXXXXXXX) before requesting an OTP.');
      return;
    }
    setSendingOtp(true);
    setOtpNotice(null);
    try {
      const res = await apiRequest<{ message: string; cooldownSeconds?: number }>(
        '/api/auth/phone/send-otp',
        {
          method: 'POST',
          body: JSON.stringify({ phone }),
        }
      );
      setOtpRequested(true);
      setOtpCooldown(res.cooldownSeconds || 60);
      setOtpNotice(res.message);
      dispatch(pushToast({ variant: 'success', message: res.message }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to send OTP code.';
      setOtpNotice(msg);
      dispatch(pushToast({ variant: 'error', message: msg }));
    } finally {
      setSendingOtp(false);
    }
  };

  const handleVerifyPhoneOtp = async () => {
    if (!/^\d{6}$/.test(otpCode.trim())) {
      setOtpNotice('Please enter the 6-digit verification code sent to your mobile.');
      return;
    }
    setVerifyingOtp(true);
    setOtpNotice(null);
    try {
      const res = await apiRequest<{ user: AuthUser; message: string }>('/api/auth/phone/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ otp: otpCode.trim() }),
      });
      dispatch(updateUserState({ ...user, ...res.user }));
      setOtpRequested(false);
      setOtpCode('');
      setOtpNotice(null);
      dispatch(pushToast({ variant: 'success', message: res.message }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OTP verification failed.';
      setOtpNotice(msg);
      dispatch(pushToast({ variant: 'error', message: msg }));
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleSelectAvatarFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (avatarInputRef.current) avatarInputRef.current.value = '';
    if (!file) return;

    setAvatarError(null);
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.type)) {
      const msg = 'Please select a valid JPEG, PNG, WebP, or GIF image file.';
      setAvatarError(msg);
      dispatch(pushToast({ variant: 'error', message: msg }));
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      const msg = 'Profile picture must be 4 MB or smaller.';
      setAvatarError(msg);
      dispatch(pushToast({ variant: 'error', message: msg }));
      return;
    }

    const previewUrl = URL.createObjectURL(file);
    const probe = new Image();
    probe.onload = () => {
      const width = probe.naturalWidth;
      const height = probe.naturalHeight;
      if (width < 32 || height < 32) {
        URL.revokeObjectURL(previewUrl);
        const msg = 'Profile picture must be at least 32 × 32 pixels.';
        setAvatarError(msg);
        dispatch(pushToast({ variant: 'error', message: msg }));
        return;
      }
      if (width > 8000 || height > 8000) {
        URL.revokeObjectURL(previewUrl);
        const msg = 'Image dimensions cannot exceed 8000 × 8000 pixels.';
        setAvatarError(msg);
        dispatch(pushToast({ variant: 'error', message: msg }));
        return;
      }
      setAvatarPreview({ file, previewUrl, width, height });
    };
    probe.onerror = () => {
      URL.revokeObjectURL(previewUrl);
      const msg = 'Unable to decode selected file as a valid image.';
      setAvatarError(msg);
      dispatch(pushToast({ variant: 'error', message: msg }));
    };
    probe.src = previewUrl;
  };

  const handleCancelAvatarPreview = () => {
    setAvatarPreview(null);
    setAvatarError(null);
  };

  const handleConfirmAvatarUpload = async () => {
    if (!avatarPreview || !user) return;
    setUploadingAvatar(true);
    setAvatarError(null);
    try {
      const formData = new FormData();
      formData.append('file', avatarPreview.file);
      formData.append('folder', 'avatars');
      formData.append('alt', `${user.name} avatar`);

      const res = await apiRequest<{ asset: MediaAsset; user?: AuthUser }>(
        '/api/users/profile/avatar',
        {
          method: 'POST',
          body: formData,
          isFormData: true,
        }
      );

      if (res.user) {
        dispatch(updateUserState({ ...user, ...res.user }));
      } else if (res.asset?.url) {
        dispatch(updateUserState({ ...user, avatarUrl: res.asset.url }));
      }
      setAvatarPreview(null);
      dispatch(pushToast({ variant: 'success', message: 'Profile picture updated.' }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to upload profile picture.';
      setAvatarError(msg);
      dispatch(
        pushToast({
          variant: 'error',
          title: 'Upload Failed',
          message: msg,
        })
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setAvatarError(null);
    try {
      const res = await apiRequest<{ user: AuthUser }>('/api/users/profile', {
        method: 'PATCH',
        body: JSON.stringify({ avatarUrl: '', avatarPublicId: '' }),
      });
      dispatch(updateUserState({ ...user, ...res.user }));
      dispatch(pushToast({ variant: 'info', message: 'Profile photo removed.' }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to remove profile photo.';
      setAvatarError(msg);
      dispatch(
        pushToast({
          variant: 'error',
          message: msg,
        })
      );
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmNewPassword) {
      dispatch(
        pushToast({
          variant: 'error',
          message: 'New password and confirmation do not match.',
        })
      );
      return;
    }
    setChangingPassword(true);
    try {
      const res = await apiRequest<{ token?: string }>('/api/users/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword: confirmNewPassword }),
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      dispatch(pushToast({ variant: 'success', message: 'Password updated successfully.' }));
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Password update failed.',
        })
      );
    } finally {
      setChangingPassword(false);
    }
  };

  const openAddAddress = () => {
    setEditingAddressId(null);
    setAddressForm(emptyAddressForm(user.name, user.phone));
    setAddressModalOpen(true);
  };

  const openEditAddress = (addr: SavedAddress) => {
    setEditingAddressId(addr._id);
    setAddressForm({
      label: addr.label,
      recipientName: addr.recipientName,
      phone: addr.phone,
      divisionCode: addr.divisionCode,
      districtCode: addr.districtCode,
      upazilaCode: addr.upazilaCode,
      areaCode: addr.areaCode,
      houseAddress: addr.houseAddress,
      roadStreet: addr.roadStreet || '',
      landmark: addr.landmark || '',
      deliveryInstructions: addr.deliveryInstructions || '',
      isDefault: addr.isDefault,
    });
    setAddressModalOpen(true);
  };

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidBangladeshPhone(addressForm.phone)) {
      dispatch(
        pushToast({
          variant: 'error',
          message: 'Please enter a valid Bangladesh mobile number (e.g. 017XXXXXXXX).',
        })
      );
      return;
    }
    setSavingAddress(true);
    try {
      const endpoint = editingAddressId
        ? `/api/users/addresses/${editingAddressId}`
        : '/api/users/addresses';
      const method = editingAddressId ? 'PATCH' : 'POST';
      const res = await apiRequest<{ addresses: SavedAddress[] }>(endpoint, {
        method,
        body: JSON.stringify(addressForm),
      });
      dispatch(updateUserState({ ...user, savedAddresses: res.addresses }));
      setAddressModalOpen(false);
      dispatch(
        pushToast({
          variant: 'success',
          message: editingAddressId ? 'Address updated.' : 'New delivery address saved.',
        })
      );
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Failed to save address.',
        })
      );
    } finally {
      setSavingAddress(false);
    }
  };

  const handleSetDefaultAddress = async (addressId: string) => {
    try {
      const res = await apiRequest<{ addresses: SavedAddress[] }>(
        `/api/users/addresses/${addressId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isDefault: true }),
        }
      );
      dispatch(updateUserState({ ...user, savedAddresses: res.addresses }));
      dispatch(pushToast({ variant: 'success', message: 'Default delivery address updated.' }));
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Unable to update default address.',
        })
      );
    }
  };

  const handleDeleteAddress = async () => {
    if (!deleteAddressId) return;
    setDeletingAddress(true);
    try {
      const res = await apiRequest<{ addresses: SavedAddress[] }>(
        `/api/users/addresses/${deleteAddressId}`,
        { method: 'DELETE' }
      );
      dispatch(updateUserState({ ...user, savedAddresses: res.addresses }));
      setDeleteAddressId(null);
      dispatch(pushToast({ variant: 'info', message: 'Address removed.' }));
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Unable to delete address.',
        })
      );
    } finally {
      setDeletingAddress(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!cancelTargetOrder) return;
    setCancellingOrder(true);
    try {
      const res = await apiRequest<{ order: OrderRecord }>(
        `/api/orders/my/${cancelTargetOrder}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: 'Cancelled by customer from My Orders' }),
        }
      );
      setOrders((prev) =>
        prev.map((o) => (o.orderNumber === cancelTargetOrder ? res.order : o))
      );
      setCancelTargetOrder(null);
      dispatch(pushToast({ variant: 'success', message: `Order ${cancelTargetOrder} cancelled.` }));
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Unable to cancel order.',
        })
      );
    } finally {
      setCancellingOrder(false);
    }
  };

  const wishlistCount = user ? user.wishlist?.length || 0 : guestWishlistIds.length;

  return (
    <div className="bg-[#F3F8F4] min-h-screen py-7">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <SeoHead title="My Account – NOVARA COMMERCE" noindex />

        <div className="flex flex-col lg:flex-row gap-6 items-start">
          {/* Left Customer Dashboard Sidebar */}
          <CustomerDashboardSidebar
            activeTab={activeTab}
            wishlistCount={wishlistCount}
          />

          {/* Right Panel */}
          <div className="flex-1 min-w-0 w-full">
            {activeTab === 'dashboard' && <CustomerDashboardOverview user={user} />}

            {activeTab === 'coupons' && <CustomerCouponsView />}

            {activeTab === 'settings' && (
              <div className="space-y-6">
                <form
                  onSubmit={handleSaveProfile}
                  className="bg-white border border-[#DCE8DF] rounded-2xl p-6 shadow-xs space-y-5"
                >
                  <div>
                    <h1 className="text-xl font-extrabold text-slate-900">Account Settings</h1>
                    <p className="text-sm text-slate-500 mt-0.5">
                      Manage your profile photo, contact details, and email notification preferences.
                    </p>
                  </div>

                  {/* Profile Avatar Upload with Validation, Preview & Confirm */}
                  <div className="p-4 rounded-xl bg-[#F7FBF8] border border-[#DCE8DF] space-y-3">
                    <input
                      ref={avatarInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      onChange={handleSelectAvatarFile}
                      className="sr-only"
                      aria-label="Choose profile picture file"
                    />
                    <div className="flex flex-wrap items-center gap-4">
                      {avatarPreview ? (
                        <div className="w-16 h-16 rounded-full overflow-hidden border-2 border-[#16A34A] shadow-sm shrink-0 bg-white">
                          <img
                            src={avatarPreview.previewUrl}
                            alt="Selected profile picture preview"
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ) : (
                        <UserAvatar
                          src={user.avatarUrl}
                          name={user.name}
                          isAuthenticated
                          sizeClassName="w-16 h-16"
                          textClassName="text-lg font-extrabold tracking-tight"
                          iconClassName="w-6 h-6"
                          authenticatedClassName="bg-[#0B3B22] text-white border-2 border-white shadow-sm"
                          imageContainerClassName="bg-white border-2 border-white shadow-sm"
                        />
                      )}

                      <div className="space-y-2 flex-1 min-w-[200px]">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => avatarInputRef.current?.click()}
                            disabled={uploadingAvatar}
                            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-400 bg-emerald-50/80 hover:bg-emerald-100/80 text-emerald-900 text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-60"
                          >
                            <ImagePlus className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {avatarPreview ? 'Choose Another Image' : 'Change Profile Picture'}
                            </span>
                          </button>

                          {avatarPreview && (
                            <>
                              <button
                                type="button"
                                onClick={handleConfirmAvatarUpload}
                                disabled={uploadingAvatar}
                                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-bold transition-colors whitespace-nowrap disabled:opacity-60"
                              >
                                {uploadingAvatar ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                ) : (
                                  <Check className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span>{uploadingAvatar ? 'Saving...' : 'Confirm & Save'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={handleCancelAvatarPreview}
                                disabled={uploadingAvatar}
                                className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-60"
                              >
                                <X className="w-3.5 h-3.5 shrink-0" />
                                <span>Cancel</span>
                              </button>
                            </>
                          )}

                          {!avatarPreview && user.avatarUrl && (
                            <button
                              type="button"
                              onClick={handleRemoveAvatar}
                              disabled={uploadingAvatar}
                              className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-red-50 hover:text-red-700 text-xs font-semibold text-slate-600 transition-colors"
                            >
                              Remove Photo
                            </button>
                          )}
                        </div>

                        {avatarPreview ? (
                          <p className="text-[11px] text-emerald-800 font-medium">
                            Preview ready ({avatarPreview.width} × {avatarPreview.height}px) — click{' '}
                            <strong>Confirm &amp; Save</strong> to apply or <strong>Cancel</strong> to keep your current avatar.
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-500 flex items-center gap-1">
                            <Camera className="w-3.5 h-3.5 text-[#15803D]" />
                            <span>JPEG, PNG, WebP or GIF up to 4 MB (minimum 32 × 32px).</span>
                          </p>
                        )}
                      </div>
                    </div>

                    {avatarError && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{avatarError}</span>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Full Name
                      </label>
                      <input
                        type="text"
                        required
                        value={profileName}
                        onChange={(e) => setProfileName(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:border-emerald-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-xs font-semibold text-slate-700">
                          Mobile Number (Bangladesh)
                        </label>
                        <span
                          className={`text-[11px] font-bold ${
                            user.phoneVerified ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {user.phoneVerified ? 'Verified' : 'Unverified'}
                        </span>
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="tel"
                          value={profilePhone}
                          onChange={(e) => setProfilePhone(e.target.value)}
                          placeholder="+880 1XXXXXXXXX"
                          className="flex-1 min-w-0 h-10 px-3 rounded-lg border border-slate-200 text-sm focus:border-emerald-600 focus:outline-none"
                        />
                        {!user.phoneVerified && (
                          <button
                            type="button"
                            disabled={sendingOtp || otpCooldown > 0 || !profilePhone.trim()}
                            onClick={handleSendPhoneOtp}
                            className="px-3 h-10 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold whitespace-nowrap disabled:opacity-50"
                          >
                            {sendingOtp
                              ? 'Sending...'
                              : otpCooldown > 0
                              ? `Resend (${otpCooldown}s)`
                              : 'Send OTP'}
                          </button>
                        )}
                      </div>
                      {otpRequested && (
                        <div className="mt-2 flex items-center gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                            placeholder="Enter 6-digit OTP"
                            aria-label="Mobile verification OTP"
                            className="w-36 h-9 px-3 rounded-lg border border-slate-200 text-sm font-mono tracking-widest focus:border-emerald-600 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={verifyingOtp || otpCode.length !== 6}
                            onClick={handleVerifyPhoneOtp}
                            className="h-9 px-3.5 rounded-lg bg-[#16A34A] hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                          >
                            {verifyingOtp ? 'Verifying...' : 'Verify Code'}
                          </button>
                        </div>
                      )}
                      {otpNotice && (
                        <p className="mt-1.5 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 flex items-start gap-1.5">
                          <Smartphone className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{otpNotice}</span>
                        </p>
                      )}
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-xs font-semibold text-slate-700">
                          Email Address
                        </label>
                        <span
                          className={`text-[11px] font-bold ${
                            user.emailVerified ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {user.emailVerified ? 'Verified' : 'Verification pending'}
                        </span>
                      </div>
                      <input
                        type="email"
                        required
                        disabled={user.authProvider !== 'local'}
                        value={profileEmail}
                        onChange={(e) => setProfileEmail(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:border-emerald-600 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500"
                      />
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-slate-500">
                          {user.authProvider !== 'local'
                            ? `Email is linked to your ${user.authProvider === 'google' ? 'Google' : user.authProvider === 'facebook' ? 'Facebook' : user.authProvider} OAuth account.`
                            : 'Changing your email requires verification via the link sent to the new address.'}
                        </p>
                        {!user.emailVerified && (
                          <button
                            type="button"
                            disabled={resendingEmail || emailCooldown > 0}
                            onClick={handleResendVerificationEmail}
                            className="text-[11px] font-bold text-emerald-700 hover:underline disabled:opacity-50"
                          >
                            {resendingEmail
                              ? 'Sending...'
                              : emailCooldown > 0
                              ? `Resend in ${emailCooldown}s`
                              : 'Resend Verification Email'}
                          </button>
                        )}
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Gender (Optional)
                      </label>
                      <select
                        aria-label="Gender"
                        value={profileGender}
                        onChange={(e) => setProfileGender(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm bg-white focus:border-emerald-600 focus:outline-none"
                      >
                        <option value="">Select Gender</option>
                        <option value="male">Male</option>
                        <option value="female">Female</option>
                        <option value="other">Other</option>
                        <option value="prefer_not_to_say">Prefer not to say</option>
                      </select>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 space-y-2.5">
                    <p className="text-sm font-bold text-slate-800">Email Notification Preferences</p>
                    <label className="flex items-center gap-2.5 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={notifPrefs.orderUpdates}
                        onChange={(e) =>
                          setNotifPrefs((p) => ({ ...p, orderUpdates: e.target.checked }))
                        }
                        className="rounded border-slate-300 text-emerald-600"
                      />
                      <span>Order confirmations, shipment & payment status updates</span>
                    </label>
                    <label className="flex items-center gap-2.5 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={notifPrefs.backInStock}
                        onChange={(e) =>
                          setNotifPrefs((p) => ({ ...p, backInStock: e.target.checked }))
                        }
                        className="rounded border-slate-300 text-emerald-600"
                      />
                      <span>Back-in-stock alerts for subscribed items</span>
                    </label>
                    <label className="flex items-center gap-2.5 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={notifPrefs.promotions}
                        onChange={(e) =>
                          setNotifPrefs((p) => ({ ...p, promotions: e.target.checked }))
                        }
                        className="rounded border-slate-300 text-emerald-600"
                      />
                      <span>Flash sales, seasonal offers & verified coupon drops</span>
                    </label>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingProfile}
                      className="px-5 py-2.5 rounded-xl bg-[#15803D] hover:bg-[#14532D] text-white text-sm font-semibold transition-colors disabled:opacity-60"
                    >
                      {savingProfile ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>

              <form
                onSubmit={handleChangePassword}
                className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4"
              >
                <div className="flex items-center gap-2">
                  <KeyRound className="w-5 h-5 text-emerald-600" />
                  <h2 className="text-lg font-bold text-slate-900">Password & Security</h2>
                </div>
                {user.authProvider !== 'local' ? (
                  <p className="text-sm text-slate-600">
                    You signed in via <strong className="capitalize">{user.authProvider}</strong> OAuth.
                    Manage your password through your connected provider.
                  </p>
                ) : (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Current Password
                        </label>
                        <input
                          type="password"
                          required
                          value={currentPassword}
                          onChange={(e) => setCurrentPassword(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:border-emerald-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          New Password (min 12 chars)
                        </label>
                        <input
                          type="password"
                          required
                          minLength={12}
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:border-emerald-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Confirm New Password
                        </label>
                        <input
                          type="password"
                          required
                          minLength={12}
                          value={confirmNewPassword}
                          onChange={(e) => setConfirmNewPassword(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:border-emerald-600 focus:outline-none"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={changingPassword}
                        className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                      >
                        {changingPassword ? 'Updating...' : 'Update Password'}
                      </button>
                    </div>
                  </>
                )}
              </form>
            </div>
          )}

          {activeTab === 'orders' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-xl font-extrabold text-slate-900">My Orders</h1>
                  <p className="text-sm text-slate-500">
                    Track shipments, inspect invoices, cancel pending orders, or request a 7-day return.
                  </p>
                </div>
              </div>

              {ordersLoading ? (
                <div className="space-y-3">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="h-24 rounded-xl bg-slate-100 animate-pulse" />
                  ))}
                </div>
              ) : ordersError ? (
                <div className="text-center py-10 border border-amber-200 bg-amber-50/40 rounded-xl space-y-2.5 px-4">
                  <AlertCircle className="w-8 h-8 text-amber-500 mx-auto" />
                  <p className="text-sm font-bold text-slate-900">Unable to load your orders</p>
                  <p className="text-xs text-slate-600">{ordersError}</p>
                  <button
                    type="button"
                    onClick={loadOrders}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry</span>
                  </button>
                </div>
              ) : orders.length === 0 ? (
                <div className="text-center py-12 border border-dashed border-slate-200 rounded-xl">
                  <Package className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700">No orders placed yet</p>
                  <Link
                    to="/shop"
                    className="inline-block mt-3 px-4 py-2 rounded-lg bg-[#16A34A] text-white text-xs font-semibold"
                  >
                    Start Shopping
                  </Link>
                </div>
              ) : (
                <div className="space-y-3">
                  {orders.map((order) => (
                    <div
                      key={order._id}
                      className="border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-emerald-200 transition-colors"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to={`/account/orders/${order.orderNumber}`}
                            className="font-mono text-sm font-bold text-slate-900 hover:text-emerald-700"
                          >
                            {order.orderNumber}
                          </Link>
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[11px] font-bold uppercase">
                            {order.orderStatus.replace(/_/g, ' ')}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-semibold uppercase">
                            Payment: {order.paymentStatus}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500">
                          {new Date(order.createdAt).toLocaleString()} · {order.items.length} item(s) ·{' '}
                          {order.shippingAddress.districtName}, {order.shippingAddress.divisionName}
                        </p>
                      </div>

                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <p className="font-mono font-bold text-slate-900">
                            {formatBdt(order.totalAmount)}
                          </p>
                          <p className="text-[11px] text-slate-500 uppercase">{order.paymentMethod}</p>
                        </div>

                        {canCustomerCancelOrder(order.orderStatus) && (
                          <button
                            type="button"
                            onClick={() => setCancelTargetOrder(order.orderNumber)}
                            className="px-3 py-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold"
                          >
                            Cancel
                          </button>
                        )}
                        <Link
                          to={`/account/orders/${order.orderNumber}`}
                          className="px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
                        >
                          Details
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {ordersTotalPages > 1 && (
                <div className="flex justify-center gap-2 pt-3">
                  <button
                    type="button"
                    disabled={ordersPage <= 1}
                    onClick={() => setOrdersPage((p) => p - 1)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <span className="px-3 py-1.5 text-xs text-slate-600">
                    Page {ordersPage} of {ordersTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={ordersPage >= ordersTotalPages}
                    onClick={() => setOrdersPage((p) => p + 1)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          )}

          {activeTab === 'addresses' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-xl font-extrabold text-slate-900">Saved Bangladesh Addresses</h1>
                  <p className="text-sm text-slate-500">
                    Manage Division, District, Upazila & Union/Area delivery destinations.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openAddAddress}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#16A34A] hover:bg-emerald-700 text-white text-sm font-semibold"
                >
                  <Plus className="w-4 h-4" />
                  Add Address
                </button>
              </div>

              {(user.savedAddresses || []).length === 0 ? (
                <div className="text-center py-12 border border-dashed border-slate-200 rounded-xl">
                  <MapPin className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700">No saved addresses yet</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Save an address for faster checkout across Bangladesh.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {(user.savedAddresses || []).map((addr) => (
                    <div
                      key={addr._id}
                      className={`border rounded-xl p-4 space-y-2 ${
                        addr.isDefault ? 'border-emerald-500 bg-emerald-50/30' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900 text-sm">{addr.label}</span>
                          {addr.isDefault && (
                            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold uppercase">
                              Default
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {!addr.isDefault && (
                            <button
                              type="button"
                              onClick={() => void handleSetDefaultAddress(addr._id)}
                              className="px-2.5 py-1 rounded-lg border border-slate-200 hover:border-emerald-500 hover:text-emerald-700 text-[11px] font-semibold text-slate-600 transition-colors"
                            >
                              Set Default
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditAddress(addr)}
                            aria-label={`Edit ${addr.label}`}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteAddressId(addr._id)}
                            aria-label={`Delete ${addr.label}`}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                      <p className="text-sm font-semibold text-slate-800">
                        {addr.recipientName} · {addr.phone}
                      </p>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        {addr.houseAddress}
                        {addr.roadStreet ? `, ${addr.roadStreet}` : ''}
                        <br />
                        {addr.areaName}, {addr.upazilaName}, {addr.districtName}, {addr.divisionName}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'reviews' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
              <h1 className="text-xl font-extrabold text-slate-900">My Product Reviews</h1>
              {reviewsLoading ? (
                <div className="h-32 rounded-xl bg-slate-100 animate-pulse" />
              ) : reviewsError ? (
                <div className="text-center py-10 border border-amber-200 bg-amber-50/40 rounded-xl space-y-2.5 px-4">
                  <AlertCircle className="w-8 h-8 text-amber-500 mx-auto" />
                  <p className="text-sm font-bold text-slate-900">Unable to load your reviews</p>
                  <p className="text-xs text-slate-600">{reviewsError}</p>
                  <button
                    type="button"
                    onClick={loadReviews}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry</span>
                  </button>
                </div>
              ) : myReviews.length === 0 ? (
                <div className="text-center py-12 border border-dashed border-slate-200 rounded-xl">
                  <Star className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700">No reviews submitted yet</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Verified reviews can be submitted after your order is delivered.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {myReviews.map((r) => {
                    const prod = typeof r.productId === 'object' ? r.productId : null;
                    return (
                      <div key={r._id} className="border border-slate-200 rounded-xl p-4 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          {prod ? (
                            <Link
                              to={`/product/${prod.slug}`}
                              className="text-sm font-bold text-slate-900 hover:text-emerald-700"
                            >
                              {prod.name}
                            </Link>
                          ) : (
                            <span className="text-sm font-bold text-slate-900">Product Review</span>
                          )}
                          <div className="flex items-center gap-2">
                            {r.verifiedPurchase && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                                <ShieldCheck className="w-3.5 h-3.5" /> Verified Purchase
                              </span>
                            )}
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-bold uppercase">
                              {r.status}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 text-amber-400">
                          {Array.from({ length: 5 }).map((_, i) => (
                            <Star
                              key={i}
                              className={`w-3.5 h-3.5 ${
                                i < r.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'
                              }`}
                            />
                          ))}
                        </div>
                        {r.title && <p className="text-sm font-semibold text-slate-800">{r.title}</p>}
                        <p className="text-xs text-slate-600 leading-relaxed">{r.comment}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Add / Edit Address Modal */}
      <Modal
        open={addressModalOpen}
        onClose={() => setAddressModalOpen(false)}
        title={editingAddressId ? 'Edit Delivery Address' : 'Add Bangladesh Delivery Address'}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSaveAddress} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Label</label>
              <input
                type="text"
                required
                value={addressForm.label}
                onChange={(e) => setAddressForm((f) => ({ ...f, label: e.target.value }))}
                placeholder="Home / Office"
                className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Recipient Name
              </label>
              <input
                type="text"
                required
                value={addressForm.recipientName}
                onChange={(e) => setAddressForm((f) => ({ ...f, recipientName: e.target.value }))}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Phone</label>
              <input
                type="tel"
                required
                value={addressForm.phone}
                onChange={(e) => setAddressForm((f) => ({ ...f, phone: e.target.value }))}
                placeholder="+880 1XXXXXXXXX"
                className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm"
              />
            </div>
          </div>

          <BangladeshLocationSelector
            idPrefix="account-addr"
            value={{
              divisionCode: addressForm.divisionCode,
              districtCode: addressForm.districtCode,
              upazilaCode: addressForm.upazilaCode,
              areaCode: addressForm.areaCode,
            }}
            onChange={(loc) => setAddressForm((f) => ({ ...f, ...loc }))}
          />

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              House / Holding / Flat Address
            </label>
            <input
              type="text"
              required
              value={addressForm.houseAddress}
              onChange={(e) => setAddressForm((f) => ({ ...f, houseAddress: e.target.value }))}
              placeholder="House 14, Flat 4B"
              className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Road / Street (Optional)
              </label>
              <input
                type="text"
                value={addressForm.roadStreet}
                onChange={(e) => setAddressForm((f) => ({ ...f, roadStreet: e.target.value }))}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Landmark (Optional)
              </label>
              <input
                type="text"
                value={addressForm.landmark}
                onChange={(e) => setAddressForm((f) => ({ ...f, landmark: e.target.value }))}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={addressForm.isDefault}
              onChange={(e) => setAddressForm((f) => ({ ...f, isDefault: e.target.checked }))}
              className="rounded border-slate-300 text-emerald-600"
            />
            <span>Set as default delivery address</span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddressModalOpen(false)}
              className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingAddress}
              className="px-5 py-2 rounded-lg bg-[#16A34A] hover:bg-emerald-700 text-white text-sm font-semibold disabled:opacity-60"
            >
              {savingAddress ? 'Saving...' : 'Save Address'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteAddressId)}
        onClose={() => setDeleteAddressId(null)}
        onConfirm={handleDeleteAddress}
        title="Delete Saved Address"
        message="Remove this delivery address from your account? Existing orders will retain their snapshot."
        confirmLabel="Delete Address"
        danger
        loading={deletingAddress}
      />

      <ConfirmDialog
        open={Boolean(cancelTargetOrder)}
        onClose={() => setCancelTargetOrder(null)}
        onConfirm={handleCancelOrder}
        title="Cancel Order"
        message={`Cancel order ${cancelTargetOrder}? Reserved stock will be released immediately.`}
        confirmLabel="Cancel Order"
        danger
        loading={cancellingOrder}
      />
      </div>
    </div>
  );
}
