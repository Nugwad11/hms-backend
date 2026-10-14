/**
 * Payments module — mounting point.
 *
 * `paymentsRouter()` is mounted in the authenticated group at `/payments`;
 * `paymentWebhookRouter()` is mounted in the public group at
 * `/payments/gateway/webhook`. The two are separate on purpose: the split is what
 * keeps the provider callback reachable without a bearer token while everything
 * else stays behind one.
 */
export { paymentWebhookRouter, paymentsRouter } from "./payment.router.js";
