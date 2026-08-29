import { timingSafeEqual } from "node:crypto";

/**
 * Stripe over plain fetch. No SDK, for the same reason src/mail.ts has none:
 * this is four POSTs and a signature check, and the web container would carry
 * a dependency for nothing.
 *
 * Four rules hold the money path together.
 *
 * **The webhook is the only writer of `users.mail_paid_until`.** A success URL
 * is a redirect the browser may never follow — a closed tab on the way back
 * from Checkout must not cost someone the month they just paid for.
 *
 * **The price is a `price` in Stripe, never an amount here.** What the mail
 * costs is a Dashboard action plus one env var, not a deploy, and the amount
 * shown on the upgrade page is read from the same object the charge uses, so
 * the two cannot disagree.
 *
 * **`current_period_end` is read from the subscription AND from its first
 * item.** Stripe moved the field onto the items in 2025; an account created
 * today answers on the item, an older one on the subscription, and reading
 * only one of them silently yields `undefined` and a paid month that never
 * lands.
 *
 * **Every write carries an idempotency key.** A retried webhook or a
 * double-clicked button must not mint a second customer or a second
 * subscription.
 */

const API = "https://api.stripe.com/v1";

/** Days of mail past the period Stripe has actually collected for. Stripe
 *  retries a failed renewal for days after the period ends, and the account is
 *  `past_due` rather than gone in that window — cutting the mail on the first
 *  failed attempt would punish a customer whose card merely expired. */
const DUNNING_GRACE_DAYS = 3;

/**
 * Whether this container can take money — and, deliberately, whether it should.
 *
 * The second half is the interesting one: **a deployed container never runs on
 * a test key.** A sandbox key on the real site takes no money and hands out a
 * month to anyone who types 4242 4242 4242 4242, and it does it quietly, which
 * is the worst way for a payment page to be wrong. Refusing is the safer
 * failure: the upgrade row disappears and the routes answer "ikke sat op
 * endnu", exactly as they did before any key existed.
 *
 * RAILWAY_ENVIRONMENT_NAME is the signal, because it is set on every deployed
 * container and on no laptop. PUBLIC_ORIGIN would look like the obvious choice
 * and is the wrong one: it is unset on the web service and defaults to
 * https://boligher.dk in src/mail.ts, so keying on it would block local
 * development with test keys — the one place test keys belong.
 */
export function stripeConfigured(): boolean {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !process.env.STRIPE_PRICE_MONTHLY) return false;
  if (key.startsWith("sk_test_") && process.env.RAILWAY_ENVIRONMENT_NAME) return false;
  return true;
}

function key(): string {
  const value = process.env.STRIPE_SECRET_KEY;
  if (!value) throw new Error("Missing STRIPE_SECRET_KEY");
  return value;
}

async function call(
  method: "GET" | "POST",
  path: string,
  form?: Record<string, string>,
  idempotencyKey?: string,
): Promise<any> {
  const headers: Record<string, string> = { authorization: `Bearer ${key()}` };
  if (form) headers["content-type"] = "application/x-www-form-urlencoded";
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  const response = await fetch(`${API}/${path}`, {
    method,
    headers,
    body: form ? new URLSearchParams(form) : undefined,
  });
  const body = await response.json();
  if (!response.ok) {
    // The error CODE rides along, because "this object is gone" and "Stripe is
    // having a bad minute" are two different answers for the webhook: one is
    // nothing to do, the other is worth a retry. The code and not the status:
    // measured, a missing customer is 404 on a retrieve and 400 on a list
    // filtered by it, and both say resource_missing.
    const error = new Error(
      `Stripe ${method} ${path}: ${response.status} ${(body as any)?.error?.message}`,
    ) as Error & { status?: number; code?: string };
    error.status = response.status;
    error.code = (body as any)?.error?.code;
    throw error;
  }
  return body;
}

/** The monthly price, read from Stripe so the page and the charge cannot
 *  disagree about what the mail costs. */
export async function monthlyPrice(): Promise<{ amount: number; currency: string }> {
  const price = await call("GET", `prices/${process.env.STRIPE_PRICE_MONTHLY}`);
  return { amount: price.unit_amount, currency: price.currency };
}

/**
 * Checkout in subscription mode. Apple Pay and Google Pay need no argument and
 * no domain registration: they are card wallets, and the hosted page offers
 * them by itself on the devices that carry them.
 *
 * `client_reference_id` is what ties the session back to an account. It rides
 * the webhook, so the write never has to trust the browser that came back.
 */
export async function createCheckoutSession(opts: {
  userId: string;
  email: string | null;
  customerId: string | null;
  lang: "da" | "en";
  successUrl: string;
  cancelUrl: string;
}): Promise<{ id: string; url: string }> {
  const form: Record<string, string> = {
    mode: "subscription",
    "line_items[0][price]": process.env.STRIPE_PRICE_MONTHLY!,
    "line_items[0][quantity]": "1",
    client_reference_id: opts.userId,
    "subscription_data[metadata][user_id]": opts.userId,
    "metadata[user_id]": opts.userId,
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
    locale: opts.lang,
  };
  // A returning customer keeps their id, so Stripe shows the card they already
  // gave us and the portal finds one customer rather than two.
  if (opts.customerId) form.customer = opts.customerId;
  else if (opts.email) form.customer_email = opts.email;

  const session = await call("POST", "checkout/sessions", form);
  return { id: session.id, url: session.url };
}

export async function createPortalSession(customerId: string, returnUrl: string): Promise<string> {
  const session = await call("POST", "billing_portal/sessions", {
    customer: customerId,
    return_url: returnUrl,
  });
  return session.url;
}

export interface Subscription {
  id: string;
  status: string;
  /** Unix seconds. Read from the subscription or its first item — see the header. */
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  /** "4242", when the default payment method is a card we can name. */
  cardLast4: string | null;
  cardBrand: string | null;
}

function shape(sub: any): Subscription {
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end ?? null;
  // A subscription usually has NO default payment method of its own: Checkout
  // stores the card on the customer, and Stripe falls back to it when charging.
  // Reading only the subscription's own field names no card on the account
  // page for almost everyone — measured, not guessed.
  const card =
    sub.default_payment_method?.card ??
    sub.customer?.invoice_settings?.default_payment_method?.card ??
    null;
  return {
    id: sub.id,
    status: sub.status,
    currentPeriodEnd: typeof end === "number" ? end : null,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    cardLast4: card?.last4 ?? null,
    cardBrand: card?.brand ?? null,
  };
}

/** The newest subscription on a customer, whatever its state — a cancelled one
 *  still has to be nameable on the account page until its period runs out. */
export async function latestSubscription(customerId: string): Promise<Subscription | null> {
  let list: any;
  try {
    list = await call(
      "GET",
      `subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=1` +
        `&expand[]=data.default_payment_method` +
        `&expand[]=data.customer.invoice_settings.default_payment_method`,
    );
  } catch (error) {
    // A customer we cannot look up is the same answer as a customer with no
    // subscription: there is nothing to grant. It happens for real — a customer
    // deleted in the Dashboard still has events in flight — and the webhook
    // must answer 200 to those, or Stripe retries an event nobody can ever act
    // on for days. Anything that is not "gone" still throws, so a bad minute at
    // Stripe becomes a 500 and a retry, which is what a retry is for.
    if ((error as { code?: string }).code === "resource_missing") return null;
    throw error;
  }
  const sub = list.data?.[0];
  return sub ? shape(sub) : null;
}

/** Cancel at period end, never immediately: the mail is paid for to that date
 *  and taking it away early would be keeping money for nothing. */
export async function setCancelAtPeriodEnd(id: string, cancel: boolean): Promise<Subscription> {
  return shape(
    await call("POST", `subscriptions/${id}`, {
      cancel_at_period_end: cancel ? "true" : "false",
      // Same expands as the read, so one Subscription shape means one thing
      // wherever it comes from.
      "expand[0]": "default_payment_method",
      "expand[1]": "customer.invoice_settings.default_payment_method",
    }),
  );
}

/** Period end plus the dunning grace, as a Date for the one column that reads it. */
export function paidUntil(sub: Subscription): Date | null {
  if (sub.currentPeriodEnd === null) return null;
  return new Date((sub.currentPeriodEnd + DUNNING_GRACE_DAYS * 86_400) * 1000);
}

/**
 * Stripe's webhook signature, verified by hand.
 *
 * The signed payload is `${timestamp}.${raw body}` — the RAW body, so the
 * caller must hand over the bytes as they arrived and never a re-serialised
 * object. A header carries one timestamp and one or more `v1` signatures
 * (Stripe sends two while a secret is being rolled), and any one of them
 * matching is a pass.
 *
 * The timestamp window is what stops a captured request being replayed a week
 * later; five minutes is Stripe's own recommendation.
 */
export function verifySignature(
  payload: string,
  header: string | null,
  secret: string,
  toleranceSeconds = 300,
): boolean {
  if (!header) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t" && v) timestamp = v;
    if (k === "v1" && v) signatures.push(v);
  }
  if (!timestamp || signatures.length === 0) return false;

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > toleranceSeconds) return false;

  const expected = new Bun.CryptoHasher("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  const want = Buffer.from(expected, "hex");
  return signatures.some((candidate) => {
    const got = Buffer.from(candidate, "hex");
    return got.length === want.length && timingSafeEqual(got, want);
  });
}
