export function ProductCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-testid="product-card-skeleton"
      className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col justify-between animate-pulse"
    >
      <div>
        <div className="aspect-square rounded-lg bg-slate-100 mb-3" />
        <div className="min-h-[2.5rem] space-y-1.5">
          <div className="h-3.5 bg-slate-200/80 rounded w-11/12" />
          <div className="h-3.5 bg-slate-100 rounded w-3/4" />
        </div>
        <div className="mt-1.5 min-h-[1.25rem] flex items-center gap-1.5">
          <div className="h-3 bg-slate-100 rounded w-20" />
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <div className="h-5 bg-slate-200/80 rounded w-24" />
        </div>
      </div>
      <div className="mt-3 h-9 rounded-lg bg-slate-100 w-full" />
    </div>
  );
}

export function ProductGridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, idx) => (
        <ProductCardSkeleton key={idx} />
      ))}
    </>
  );
}
