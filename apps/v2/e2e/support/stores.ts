/* Zinc's public product search, which a store search asks one store at a time.
   Every product is made up. */

type Product = { title: string; url: string; price_cents: number };

const PRODUCTS: Record<string, Product> = {
  homedepot: {
    title: "Sample Fryer Thermostat",
    url: "https://www.homedepot.com/p/Sample-Fryer-Thermostat/300000001",
    price_cents: 8420,
  },
  lowes: {
    title: "Sample Commercial Fryer Thermostat",
    url: "https://www.lowes.com/pd/Sample-Fryer-Thermostat/1000000001",
    price_cents: 9100,
  },
  amazon: { title: "Sample Thermostat Knob", url: "https://www.amazon.com/dp/B00SAMPLE1", price_cents: 1295 },
};

export async function answerStores(request: Request): Promise<Response> {
  const { id, params } = await request.json();
  const [store] = params.arguments.retailers as string[];
  return Response.json({ jsonrpc: "2.0", id, result: { structuredContent: { results: [PRODUCTS[store]] } } });
}
