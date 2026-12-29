type PriceItem = {
  type?: string;
  interval?: string;
  price?: number;
};

export type PlanPrices = Record<string, number | undefined>;

export function monthlyPlanPrice(product: { items?: readonly PriceItem[] } | undefined) {
  const prices = product?.items?.filter((item) => item.type === "price" || item.type === "priced_feature");
  const item = prices?.length === 1 ? prices[0] : undefined;
  return item?.type === "price" && item.interval === "month" && typeof item.price === "number" &&
    Number.isFinite(item.price) && item.price > 0
    ? item.price
    : undefined;
}
