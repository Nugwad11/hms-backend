/**
 * Fees module — mounting point.
 *
 * Exposes one router, `feesRouter()`, mounted at `/fees`. The price-list
 * catalogue lives beside billing because the write-path draws from it, but it is
 * its own module: it has one model, one shape, and no reason to depend on the
 * billing service (§4.3).
 */
export { feesRouter } from "./fees.router.js";
