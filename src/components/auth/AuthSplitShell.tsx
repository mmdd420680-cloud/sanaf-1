import type { ReactNode } from 'react';
import {
  ArrowRight,
  BadgePercent,
  Headset,
  Heart,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Zap,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { sanitizeHref } from '../../../shared/security.ts';
import heroShopperImg from '../../assets/images/hero_shopper_bags_1795621229978.jpg';
import type { StoreSettings } from '../../types/domain.ts';
import { SafeImage } from '../ui/SafeImage.tsx';
import { SeoHead } from '../ui/SeoHead.tsx';

export interface AuthBenefitItem {
  icon: 'zap' | 'percent' | 'headset';
  label: string;
}

interface AuthSplitShellProps {
  storeSettings?: StoreSettings | null;
  seoTitle: string;
  seoDescription: string;
  headerPromptText: string;
  headerActionLabel: string;
  onHeaderAction: () => void;
  heroBadgeText?: string;
  heroHeadingLead: string;
  heroHeadingHighlight: string;
  heroHeadingTail?: string;
  heroSubtitle: string;
  heroBenefits: AuthBenefitItem[];
  children: ReactNode;
}

export function AuthSplitShell({
  storeSettings,
  seoTitle,
  seoDescription,
  headerPromptText,
  headerActionLabel,
  onHeaderAction,
  heroBadgeText = 'Secure & Trusted',
  heroHeadingLead,
  heroHeadingHighlight,
  heroHeadingTail,
  heroSubtitle,
  heroBenefits,
  children,
}: AuthSplitShellProps) {
  const brandName = storeSettings?.storeName?.trim() || 'NOVARA COMMERCE';
  const brandWords = brandName.split(/\s+/);
  const firstWord = brandWords[0] || 'NOVARA';
  const restWords = brandWords.slice(1).join(' ');
  const tagline = storeSettings?.tagline?.trim() || 'Shop Smart, Live Better';
  const customLogoUrl = sanitizeHref(storeSettings?.headerSettings?.logoUrl);

  return (
    <div className="relative min-h-screen overflow-hidden bg-gradient-to-br from-[#F3FBF4] via-[#ECF9EF] to-[#E2F6E7] text-slate-900 flex flex-col">
      <SeoHead title={seoTitle} description={seoDescription} noindex />

      {/* Ambient decorative curves & corner dot grids */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <svg
          className="absolute -top-24 left-1/4 w-[680px] h-[260px] text-emerald-200/45"
          viewBox="0 0 680 260"
          fill="none"
        >
          <path
            d="M0 120C140 20 340 220 520 90C600 32 650 60 680 110V0H0V120Z"
            fill="currentColor"
          />
        </svg>
        <svg
          className="absolute -bottom-12 left-0 w-full h-[180px] text-[#B7EBC2]/65"
          viewBox="0 0 1440 180"
          preserveAspectRatio="none"
          fill="none"
        >
          <path
            d="M0 120C320 40 720 180 1140 85C1290 50 1390 70 1440 95V180H0V120Z"
            fill="currentColor"
          />
        </svg>
        <div
          className="hidden sm:grid grid-cols-5 gap-2.5 absolute top-20 right-6 opacity-35"
          style={{ color: '#22C55E' }}
        >
          {Array.from({ length: 20 }).map((_, idx) => (
            <span key={idx} className="w-1.5 h-1.5 rounded-full bg-current" />
          ))}
        </div>
        <div
          className="hidden sm:grid grid-cols-5 gap-2.5 absolute bottom-10 left-6 opacity-35"
          style={{ color: '#22C55E' }}
        >
          {Array.from({ length: 20 }).map((_, idx) => (
            <span key={idx} className="w-1.5 h-1.5 rounded-full bg-current" />
          ))}
        </div>
      </div>

      {/* Top Navigation Header */}
      <header className="relative z-10 w-full max-w-[1140px] mx-auto px-3.5 sm:px-6 pt-4 sm:pt-7 pb-3 flex items-center justify-between gap-2 sm:gap-3">
        <Link
          to="/"
          className="flex items-center gap-2 sm:gap-3 min-w-0 overflow-hidden group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A] rounded-xl"
        >
          {customLogoUrl ? (
            <SafeImage
              src={customLogoUrl}
              alt={brandName}
              className="h-8 sm:h-10 w-auto max-w-[145px] sm:max-w-[170px] object-contain"
              loading="eager"
            />
          ) : (
            <>
              <span className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-br from-[#22C55E] to-[#15803D] flex items-center justify-center text-white shadow-[0_6px_16px_rgba(22,163,74,0.28)] shrink-0 transition-transform group-hover:scale-[1.03]">
                <ShoppingBag className="w-4 h-4 sm:w-5 sm:h-5" />
              </span>
              <span className="min-w-0 pr-0.5">
                <span className="flex flex-col min-[380px]:flex-row min-[380px]:items-baseline min-[380px]:gap-1.5 font-display text-[13px] min-[380px]:text-[15px] sm:text-xl font-extrabold tracking-tight leading-[1.1] sm:leading-none">
                  <span className="text-slate-900">{firstWord}</span>
                  {restWords ? (
                    <span className="text-[#16A34A] text-[10px] min-[380px]:text-[15px] sm:text-xl font-extrabold">
                      {restWords}
                    </span>
                  ) : null}
                </span>
                <span className="hidden min-[380px]:block text-[10px] sm:text-[11px] font-medium text-slate-500 mt-0.5 truncate">
                  {tagline}
                </span>
              </span>
            </>
          )}
        </Link>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <span className="hidden sm:inline text-xs font-medium text-slate-600">
            {headerPromptText}
          </span>
          <button
            type="button"
            onClick={onHeaderAction}
            className="inline-flex items-center gap-1 sm:gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-full border border-[#86EFAC] bg-white/95 hover:bg-emerald-50 text-[#15803D] text-[11px] sm:text-sm font-bold whitespace-nowrap shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A]"
          >
            <span>{headerActionLabel}</span>
            <ArrowRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
          </button>
        </div>
      </header>

      {/* Main Split Card Canvas */}
      <main className="relative z-10 flex-1 w-full max-w-[1140px] mx-auto px-4 sm:px-6 py-4 sm:py-6 flex items-center justify-center">
        <div className="w-full max-w-[1100px] rounded-[24px] sm:rounded-[28px] overflow-hidden bg-white shadow-[0_24px_64px_rgba(15,23,42,0.10)] border border-emerald-100/90 grid grid-cols-1 lg:grid-cols-12">
          {/* Left Promotional Hero Column */}
          <section
            aria-label="Account benefits"
            className="lg:col-span-7 relative overflow-hidden bg-gradient-to-br from-[#F2FCF4] via-[#E1F7E6] to-[#B7ECC3] px-6 sm:px-10 pt-8 pb-12 sm:py-11 flex flex-col justify-between min-h-[340px] lg:min-h-[600px]"
          >
            {/* Organic curved bottom ribbons */}
            <svg
              className="pointer-events-none absolute inset-x-0 bottom-0 w-full h-16 sm:h-36 text-[#52C466]/45"
              viewBox="0 0 700 180"
              preserveAspectRatio="none"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M0 110C155 155 340 45 700 115V180H0V110Z"
                fill="currentColor"
              />
            </svg>
            <svg
              className="pointer-events-none absolute inset-x-0 bottom-0 w-full h-12 sm:h-28 text-[#2DB34A]/55"
              viewBox="0 0 700 130"
              preserveAspectRatio="none"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M0 95C210 35 450 135 700 55V130H0V95Z"
                fill="currentColor"
              />
            </svg>

            {/* Shopper Photography (Desktop & Tablet seamless gradient fade) */}
            <div
              className="pointer-events-none hidden sm:block absolute inset-y-0 right-0 w-[64%] overflow-hidden"
              style={{
                maskImage:
                  'linear-gradient(to right, transparent 0%, rgba(0,0,0,0.55) 26%, rgba(0,0,0,1) 56%)',
                WebkitMaskImage:
                  'linear-gradient(to right, transparent 0%, rgba(0,0,0,0.55) 26%, rgba(0,0,0,1) 56%)',
              }}
            >
              <SafeImage
                src={heroShopperImg}
                alt={`Happy ${brandName} customer holding shopping bags`}
                className="w-full h-full object-cover object-[center_18%]"
                loading="eager"
              />
              <div className="absolute inset-0 bg-gradient-to-r from-[#E4F7E8]/85 via-[#E4F7E8]/25 to-transparent" />
              <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-[#3BB857]/35 to-transparent" />

              <div
                aria-hidden="true"
                className="absolute top-12 left-[36%] w-10 h-10 rounded-xl bg-white/95 shadow-md flex items-center justify-center text-[#16A34A] -rotate-6"
              >
                <Heart className="w-5 h-5 fill-[#22C55E] text-[#16A34A]" />
              </div>
              <div
                aria-hidden="true"
                className="absolute top-20 right-6 w-11 h-11 rounded-xl bg-[#22C55E] shadow-lg flex items-center justify-center text-white rotate-6"
              >
                <ShoppingCart className="w-5 h-5" />
              </div>
            </div>

            {/* Hero Copy & Value Stack */}
            <div className="relative z-10 max-w-[360px] space-y-5 my-auto">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/90 border border-[#86EFAC] text-[#15803D] text-xs font-bold shadow-xs">
                <span className="w-5 h-5 rounded-full bg-[#16A34A] text-white flex items-center justify-center">
                  <ShieldCheck className="w-3.5 h-3.5" />
                </span>
                <span>{heroBadgeText}</span>
              </div>

              <div className="space-y-3">
                <h2 className="font-display text-3xl sm:text-[38px] font-extrabold tracking-tight leading-[1.12] text-slate-900">
                  {heroHeadingLead}
                  <br />
                  <span className="text-[#16A34A]">{heroHeadingHighlight}</span>
                  {heroHeadingTail ? ` ${heroHeadingTail}` : ''}
                </h2>
                <p className="text-sm sm:text-[15px] leading-relaxed text-slate-700 font-medium">
                  {heroSubtitle}
                </p>
              </div>

              <ul className="space-y-3 pt-1">
                {heroBenefits.map((benefit) => (
                  <li key={benefit.label} className="flex items-center gap-3">
                    <span className="w-9 h-9 rounded-full bg-white/95 border border-[#BBF7D0] text-[#16A34A] flex items-center justify-center shadow-2xs shrink-0">
                      {benefit.icon === 'zap' && <Zap className="w-4 h-4 fill-[#16A34A]/15" />}
                      {benefit.icon === 'percent' && <BadgePercent className="w-4 h-4" />}
                      {benefit.icon === 'headset' && <Headset className="w-4 h-4" />}
                    </span>
                    <span className="text-sm font-bold text-slate-900 leading-snug">
                      {benefit.label}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          {/* Right Form Card Column */}
          <section
            aria-label="Customer authentication form"
            className="lg:col-span-5 bg-white px-6 sm:px-8 py-8 sm:py-10 flex flex-col justify-center border-t lg:border-t-0 lg:border-l border-slate-100"
          >
            {/* Card Header Brand Lockup */}
            {!customLogoUrl && (
              <div className="flex items-center justify-center gap-2.5 mb-4">
                <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#22C55E] to-[#15803D] flex items-center justify-center text-white shadow-xs shrink-0">
                  <ShoppingBag className="w-4.5 h-4.5" />
                </span>
                <div className="text-left leading-none">
                  <span className="block font-display text-base font-extrabold tracking-tight">
                    <span className="text-slate-900">{firstWord}</span>
                    {restWords ? <span className="text-[#16A34A]"> {restWords}</span> : null}
                  </span>
                  <span className="block text-[10px] font-medium text-slate-500 mt-0.5">
                    {tagline}
                  </span>
                </div>
              </div>
            )}
            {children}
          </section>
        </div>
      </main>
    </div>
  );
}
