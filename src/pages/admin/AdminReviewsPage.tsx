import { useCallback, useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  Flag,
  Search,
  ShieldCheck,
  Star,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAppDispatch } from '../../app/hooks.ts';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { SafeImage } from '../../components/ui/SafeImage.tsx';
import { pushToast } from '../../features/toast/toastSlice.ts';
import { apiRequest } from '../../lib/api.ts';
import type { ReviewItem } from '../../types/domain.ts';

export function AdminReviewsPage() {
  const dispatch = useAppDispatch();
  const [statusFilter, setStatusFilter] = useState('pending');
  const [ratingFilter, setRatingFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [inspecting, setInspecting] = useState<ReviewItem | null>(null);
  const [moderating, setModerating] = useState<ReviewItem | null>(null);
  const [decision, setDecision] = useState<'approved' | 'pending' | 'rejected'>('approved');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const [deletingReview, setDeletingReview] = useState<ReviewItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadReviews = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (statusFilter) params.set('status', statusFilter);
    if (ratingFilter) params.set('rating', ratingFilter);
    if (appliedSearch.trim()) params.set('q', appliedSearch.trim());
    params.set('page', String(page));
    params.set('limit', '20');

    apiRequest<{
      reviews: ReviewItem[];
      total?: number;
      page?: number;
      totalPages?: number;
    }>(`/api/reviews/admin/list?${params.toString()}`)
      .then((res) => {
        setReviews(res.reviews || []);
        setTotal(typeof res.total === 'number' ? res.total : (res.reviews || []).length);
        setTotalPages(Math.max(1, res.totalPages || 1));
      })
      .catch((err) => {
        dispatch(
          pushToast({
            variant: 'error',
            message: err instanceof Error ? err.message : 'Failed to load customer reviews.',
          })
        );
      })
      .finally(() => setLoading(false));
  }, [statusFilter, ratingFilter, appliedSearch, page, dispatch]);

  useEffect(() => {
    loadReviews();
  }, [loadReviews]);

  const handleQuickModeration = async (
    review: ReviewItem,
    nextStatus: 'approved' | 'pending' | 'rejected'
  ) => {
    try {
      await apiRequest(`/api/reviews/admin/${review._id}/moderate`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      dispatch(pushToast({ variant: 'success', message: `Review marked ${nextStatus}.` }));
      loadReviews();
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Moderation failed.',
        })
      );
    }
  };

  const handleModerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moderating) return;
    setSaving(true);
    try {
      await apiRequest(`/api/reviews/admin/${moderating._id}/moderate`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: decision,
          moderationReason: reason || undefined,
        }),
      });
      setModerating(null);
      dispatch(pushToast({ variant: 'success', message: `Review marked ${decision}.` }));
      loadReviews();
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Moderation failed.',
        })
      );
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDeleteReview = async () => {
    if (!deletingReview) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/reviews/admin/${deletingReview._id}`, { method: 'DELETE' });
      dispatch(pushToast({ variant: 'info', message: 'Review deleted.' }));
      setDeletingReview(null);
      loadReviews();
    } catch (err) {
      dispatch(
        pushToast({
          variant: 'error',
          message: err instanceof Error ? err.message : 'Unable to delete review.',
        })
      );
    } finally {
      setDeleting(false);
    }
  };

  const inspectedProduct =
    inspecting && inspecting.productId && typeof inspecting.productId === 'object'
      ? inspecting.productId
      : null;
  const inspectedUser =
    inspecting && inspecting.userId && typeof inspecting.userId === 'object'
      ? inspecting.userId
      : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'pending', label: 'Pending Queue' },
            { id: 'approved', label: 'Approved' },
            { id: 'rejected', label: 'Rejected' },
            { id: 'reported', label: 'Reported' },
            { id: '', label: 'All Reviews' },
          ].map((tab) => (
            <button
              key={tab.id || 'all'}
              type="button"
              onClick={() => {
                setStatusFilter(tab.id);
                setPage(1);
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
                statusFilter === tab.id
                  ? 'bg-[#16A34A] text-white'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setAppliedSearch(searchInput);
            setPage(1);
          }}
          className="flex flex-wrap sm:flex-nowrap items-center gap-2"
        >
          <div className="relative flex-1 sm:w-64 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search customer, review, product..."
              aria-label="Search customer reviews"
              className="w-full h-9 pl-8 pr-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#16A34A]"
            />
          </div>
          <select
            value={ratingFilter}
            onChange={(e) => {
              setRatingFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by star rating"
            className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700"
          >
            <option value="">All Ratings</option>
            <option value="5">5 Stars</option>
            <option value="4">4 Stars</option>
            <option value="3">3 Stars</option>
            <option value="2">2 Stars</option>
            <option value="1">1 Star</option>
          </select>
          <button
            type="submit"
            className="h-9 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold shrink-0"
          >
            Filter
          </button>
          {(appliedSearch || ratingFilter) && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                setAppliedSearch('');
                setRatingFilter('');
                setPage(1);
              }}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-600 shrink-0"
            >
              Reset
            </button>
          )}
        </form>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading reviews...</div>
        ) : reviews.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No reviews matched your filters.
          </div>
        ) : (
          reviews.map((rev) => {
            const prod = typeof rev.productId === 'object' ? rev.productId : null;
            const userObj = rev.userId && typeof rev.userId === 'object' ? rev.userId : null;
            const reviewerEmail = userObj?.email;
            return (
              <div
                key={rev._id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1.5 min-w-0 flex-1 break-words">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-sm text-slate-900">{rev.userName}</span>
                    {reviewerEmail && (
                      <span className="text-[11px] text-slate-500">{reviewerEmail}</span>
                    )}
                    <span className="text-xs text-slate-500">
                      on <strong>{prod?.name || 'Product'}</strong>
                      {prod?.sku ? ` (${prod.sku})` : ''}
                    </span>
                    {rev.verifiedPurchase && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                        <ShieldCheck className="w-3.5 h-3.5" /> Verified Buyer
                      </span>
                    )}
                    {rev.reports && rev.reports.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600">
                        <Flag className="w-3.5 h-3.5" /> {rev.reports.length} report(s)
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Star
                        key={i}
                        className={`w-3.5 h-3.5 ${
                          i < rev.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'
                        }`}
                      />
                    ))}
                    <span className="ml-1 px-2 py-0.5 rounded bg-slate-100 text-[10px] font-bold uppercase text-slate-700">
                      {rev.status}
                    </span>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {new Date(rev.createdAt).toLocaleDateString('en-BD', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                      })}
                    </span>
                  </div>
                  {rev.title && <p className="text-xs font-bold text-slate-800">{rev.title}</p>}
                  <p className="text-xs text-slate-600 max-w-2xl break-words line-clamp-3">
                    {rev.comment}
                  </p>
                  {rev.images && rev.images.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {rev.images.map((img, idx) => (
                        <div
                          key={img.publicId || idx}
                          className="w-12 h-12 rounded-lg overflow-hidden border border-slate-200 bg-slate-50"
                        >
                          <SafeImage
                            src={img.url}
                            alt={img.alt || `Review photo ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setInspecting(rev)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Inspect</span>
                  </button>
                  {rev.status !== 'approved' && (
                    <button
                      type="button"
                      onClick={() => void handleQuickModeration(rev, 'approved')}
                      className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold"
                    >
                      Approve
                    </button>
                  )}
                  {rev.status === 'approved' && (
                    <button
                      type="button"
                      onClick={() => void handleQuickModeration(rev, 'pending')}
                      className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-semibold"
                    >
                      Unpublish
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setModerating(rev);
                      setDecision(rev.status || 'approved');
                      setReason(rev.moderationReason || '');
                    }}
                    className="px-3.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                  >
                    Moderate
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletingReview(rev)}
                    className="px-3 py-1.5 rounded-lg border border-red-200 hover:bg-red-50 text-red-600 text-xs font-semibold"
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <span>
            Showing page <strong>{page}</strong> of <strong>{totalPages}</strong> ({total} reviews)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Review Inspection Modal */}
      <Modal
        open={Boolean(inspecting)}
        onClose={() => setInspecting(null)}
        title="Inspect Customer Review"
        maxWidthClass="max-w-xl"
      >
        {inspecting && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-3 bg-slate-50 rounded-xl p-3.5 border border-slate-200">
              <div className="space-y-1">
                <p className="font-bold text-sm text-slate-900">{inspecting.userName}</p>
                {inspectedUser?.email && (
                  <p className="text-slate-600">{inspectedUser.email}</p>
                )}
                <div className="flex items-center gap-2 pt-0.5">
                  <span className="inline-flex items-center gap-0.5">
                    {Array.from({ length: 5 }).map((_, idx) => (
                      <Star
                        key={idx}
                        className={`w-3.5 h-3.5 ${
                          idx < inspecting.rating
                            ? 'fill-amber-400 text-amber-400'
                            : 'text-slate-300'
                        }`}
                      />
                    ))}
                  </span>
                  {inspecting.verifiedPurchase && (
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                      <ShieldCheck className="w-3.5 h-3.5" /> Verified Buyer
                    </span>
                  )}
                </div>
              </div>
              <div className="text-right space-y-1">
                <span className="inline-block px-2.5 py-0.5 rounded-full bg-white border border-slate-200 font-bold uppercase text-[10px] text-slate-700">
                  {inspecting.status}
                </span>
                <p className="text-[11px] text-slate-500">
                  Submitted {new Date(inspecting.createdAt).toLocaleString()}
                </p>
              </div>
            </div>

            {inspectedProduct && (
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200">
                <div className="min-w-0">
                  <p className="font-bold text-slate-900 truncate">{inspectedProduct.name}</p>
                  {inspectedProduct.sku && (
                    <p className="text-[11px] text-slate-500 font-mono">SKU: {inspectedProduct.sku}</p>
                  )}
                </div>
                {inspectedProduct.slug && (
                  <Link
                    to={`/product/${inspectedProduct.slug}`}
                    target="_blank"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 font-semibold hover:bg-emerald-100 shrink-0"
                  >
                    <span>View Product</span>
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              {inspecting.title && (
                <p className="text-sm font-bold text-slate-900">{inspecting.title}</p>
              )}
              <p className="text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">
                {inspecting.comment}
              </p>
            </div>

            {inspecting.images && inspecting.images.length > 0 && (
              <div className="space-y-1.5">
                <p className="font-semibold text-slate-700">Customer Photos</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {inspecting.images.map((img, idx) => (
                    <a
                      key={img.publicId || idx}
                      href={img.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block aspect-square rounded-xl overflow-hidden border border-slate-200 bg-slate-50"
                    >
                      <SafeImage
                        src={img.url}
                        alt={img.alt || `Review image ${idx + 1}`}
                        className="w-full h-full object-cover"
                      />
                    </a>
                  ))}
                </div>
              </div>
            )}

            {inspecting.reports && inspecting.reports.length > 0 && (
              <div className="rounded-xl bg-red-50 border border-red-200 p-3 space-y-1.5">
                <p className="font-bold text-red-700">
                  Customer Reports ({inspecting.reports.length})
                </p>
                <ul className="space-y-1 text-red-800 list-disc pl-4">
                  {inspecting.reports.map((rep, idx) => (
                    <li key={idx}>
                      {rep.reason}{' '}
                      <span className="text-red-500">
                        ({new Date(rep.createdAt).toLocaleDateString()})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {(inspecting.moderationReason || inspecting.moderatedAt) && (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
                <p className="font-semibold text-slate-800">Moderation History</p>
                {inspecting.moderationReason && (
                  <p className="text-slate-600">{inspecting.moderationReason}</p>
                )}
                {inspecting.moderatedAt && (
                  <p className="text-[11px] text-slate-500">
                    Moderated on {new Date(inspecting.moderatedAt).toLocaleString()}
                  </p>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  const target = inspecting;
                  setInspecting(null);
                  setModerating(target);
                  setDecision(target.status || 'approved');
                  setReason(target.moderationReason || '');
                }}
                className="px-4 py-2 rounded-lg bg-[#16A34A] text-white font-semibold hover:bg-emerald-700"
              >
                Moderate Review
              </button>
              <button
                type="button"
                onClick={() => setInspecting(null)}
                className="px-4 py-2 rounded-lg bg-slate-100 text-slate-700 font-semibold"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(moderating)}
        onClose={() => setModerating(null)}
        title="Moderate Customer Review"
      >
        {moderating && (
          <form onSubmit={handleModerate} className="space-y-4">
            <div className="bg-slate-50 rounded-xl p-3 text-xs space-y-1">
              <p className="font-bold text-slate-900">
                {moderating.userName} ({moderating.rating}★)
              </p>
              <p className="text-slate-700">{moderating.comment}</p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Decision</label>
              <select
                value={decision}
                onChange={(e) =>
                  setDecision(e.target.value as 'approved' | 'pending' | 'rejected')
                }
                className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm bg-white"
              >
                <option value="approved">Approve &amp; Publish (Product Page &amp; Homepage)</option>
                <option value="pending">Unpublish to Pending</option>
                <option value="rejected">Reject / Hide Review</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Moderation Note (Optional)
              </label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModerating(null)}
                className="px-4 py-2 rounded-lg bg-slate-100 text-slate-700 text-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 rounded-lg bg-[#16A34A] text-white text-sm font-semibold disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Confirm Decision'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deletingReview)}
        onClose={() => setDeletingReview(null)}
        onConfirm={() => void handleConfirmDeleteReview()}
        title="Delete Customer Review?"
        message={
          deletingReview
            ? `Permanently delete the ${deletingReview.rating}★ review by ${deletingReview.userName}? This recalculates the product rating immediately and cannot be undone.`
            : ''
        }
        confirmLabel="Delete Review"
        danger
        loading={deleting}
      />
    </div>
  );
}
