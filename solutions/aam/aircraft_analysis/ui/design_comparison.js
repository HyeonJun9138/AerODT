// A proposal may be taken over unless it was asked to be the best and does not fly.
export const canApply=review=>review?.kind!=='optimize'||review.data?.after?.feasible===true;
