import { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, ImagePlus, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { validateImageUploadMeta } from '../../../shared/wishlistHelpers.ts';
import { useAppDispatch } from '../../app/hooks.ts';
import { pushToast } from '../../features/toast/toastSlice.ts';
import { apiRequest } from '../../lib/api.ts';
import type { MediaAsset } from '../../types/domain.ts';
import { SafeImage } from './SafeImage.tsx';

interface CloudinaryUploadFieldProps {
  folder:
    | 'products'
    | 'categories'
    | 'brands'
    | 'cms'
    | 'footer'
    | 'promotions'
    | 'banners'
    | 'slideshows'
    | 'wishlist'
    | 'cart'
    | 'avatars'
    | 'navigation';
  onUploaded: (asset: MediaAsset, response?: unknown) => void;
  label?: string;
  endpoint?: string;
  maxSizeMb?: number;
  className?: string;
  previewUrl?: string | null;
  previewAlt?: string;
  onRemove?: () => void;
  showPreview?: boolean;
  previewClassName?: string;
  helperText?: string;
  removeLabel?: string;
}

export function CloudinaryUploadField({
  folder,
  onUploaded,
  label = 'Upload Image via Cloudinary',
  endpoint = '/api/cms/admin/upload',
  maxSizeMb = 6,
  className = '',
  previewUrl,
  previewAlt = 'Image preview',
  onRemove,
  showPreview = true,
  previewClassName = 'w-20 h-14',
  helperText,
  removeLabel = 'Remove',
}: CloudinaryUploadFieldProps) {
  const dispatch = useAppDispatch();
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const localObjectUrlRef = useRef<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const revokeLocalPreview = () => {
    if (localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current);
      localObjectUrlRef.current = null;
    }
    setLocalPreviewUrl(null);
  };

  useEffect(() => {
    return () => {
      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current);
        localObjectUrlRef.current = null;
      }
    };
  }, []);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (inputRef.current) inputRef.current.value = '';
    if (!file) return;

    setUploadError(null);
    const metaCheck = validateImageUploadMeta({
      mimeType: file.type,
      sizeBytes: file.size,
      maxBytes: maxSizeMb * 1024 * 1024,
    });
    if (!metaCheck.valid) {
      const msg = metaCheck.error || `Select a valid image up to ${maxSizeMb} MB.`;
      setUploadError(msg);
      dispatch(pushToast({ variant: 'error', message: msg }));
      return;
    }

    revokeLocalPreview();
    const objectUrl = URL.createObjectURL(file);
    localObjectUrlRef.current = objectUrl;
    setLocalPreviewUrl(objectUrl);

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('folder', folder);
      formData.append('alt', file.name.replace(/\.[^.]+$/, ''));

      const res = await apiRequest<{ asset: MediaAsset }>(endpoint, {
        method: 'POST',
        body: formData,
        isFormData: true,
      });

      if (!res?.asset || typeof res.asset.url !== 'string' || !res.asset.url.trim()) {
        throw new Error('Server returned an invalid image upload response.');
      }

      onUploaded(res.asset, res);
      dispatch(pushToast({ variant: 'success', message: 'Image uploaded successfully.' }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Image upload failed.';
      setUploadError(msg);
      dispatch(
        pushToast({
          variant: 'error',
          title: 'Upload Failed',
          message: msg,
        })
      );
    } finally {
      setUploading(false);
      revokeLocalPreview();
    }
  };

  const normalizedPreview = typeof previewUrl === 'string' ? previewUrl.trim() : '';
  const hasPersistedPreview = showPreview && previewUrl !== undefined && Boolean(normalizedPreview);

  return (
    <div className={`space-y-2 ${className}`}>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        onChange={handleFileChange}
        className="sr-only"
        id={inputId}
      />

      {localPreviewUrl && (
        <div className="flex items-center gap-3 p-2 rounded-xl border border-emerald-200 bg-emerald-50/60">
          <div className={`relative overflow-hidden rounded-lg border border-emerald-200 bg-white shrink-0 ${previewClassName}`}>
            <img
              src={localPreviewUrl}
              alt="Uploading local preview"
              className="w-full h-full object-cover opacity-80"
            />
            <span className="absolute inset-0 bg-slate-900/35 flex items-center justify-center">
              <Loader2 className="w-4 h-4 text-white animate-spin" />
            </span>
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-[11px] font-bold text-emerald-900 truncate">
              Uploading selected image...
            </p>
            <div className="h-1.5 w-full rounded-full bg-emerald-200 overflow-hidden">
              <div className="h-full w-2/3 rounded-full bg-[#16A34A] animate-pulse" />
            </div>
          </div>
        </div>
      )}

      {hasPersistedPreview ? (
        <div className="flex flex-wrap items-center justify-between gap-2.5 p-2 rounded-xl border border-slate-200 bg-slate-50/90">
          <div className="flex items-center gap-2.5 min-w-0">
            <SafeImage
              src={normalizedPreview}
              alt={previewAlt}
              className={`${previewClassName} object-cover rounded-lg border border-slate-200 bg-white shrink-0`}
            />
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-slate-800 truncate">{label}</p>
              <p className="text-[10px] text-emerald-700 font-semibold">Image attached</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-800 text-[11px] font-semibold transition-colors disabled:opacity-60"
            >
              {uploading ? (
                <Loader2 className="w-3 h-3 animate-spin shrink-0" />
              ) : (
                <RefreshCw className="w-3 h-3 shrink-0" />
              )}
              <span>{uploading ? 'Uploading...' : 'Replace'}</span>
            </button>
            {onRemove && (
              <button
                type="button"
                onClick={() => {
                  setUploadError(null);
                  onRemove();
                }}
                disabled={uploading}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 text-[11px] font-semibold transition-colors disabled:opacity-60"
              >
                <Trash2 className="w-3 h-3 shrink-0" />
                <span>{removeLabel}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="w-full min-w-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-emerald-400 bg-emerald-50/70 hover:bg-emerald-100/70 text-emerald-800 text-xs font-semibold text-center leading-snug transition-colors disabled:opacity-60"
          >
            {uploading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <ImagePlus className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="min-w-0 break-words">{uploading ? 'Uploading...' : label}</span>
          </button>
          {helperText && <p className="text-[11px] text-slate-500">{helperText}</p>}
        </div>
      )}

      {uploadError && (
        <p
          role="alert"
          className="flex items-start gap-1.5 text-[11px] font-medium text-red-600 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{uploadError}</span>
        </p>
      )}
    </div>
  );
}
