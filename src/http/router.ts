/**
 * The root API router.
 *
 * Mounted at `API_BASE_PATH` by `app.ts`. It owns exactly three decisions, and
 * keeping them in one file is what makes them auditable:
 *
 *   1. **Which paths exist.** The mount table below is the whole public surface.
 *      §1.2's endpoint table is the contract; a path that is not here does not
 *      exist, and `notFoundFor` answers for it.
 *   2. **What each path requires.** Public, or authenticated-and-tenant-scoped.
 *      Authentication is applied by wrapping a group of mounts rather than
 *      repeating it per route, so a new module cannot accidentally be added
 *      unauthenticated.
 *   3. **The route prefix each mount contributes**, via `tagMount`. That is the
 *      only place the prefix is known, so it is the only place it is recorded.
 *
 * ## Unmatched paths answer 401, not 404 — deliberately
 *
 * The authenticated group is mounted at the API root with no prefix of its own, so
 * `authenticate` runs for every request under `API_BASE_PATH` whether or not a route
 * matches. The consequences are intentional and are asserted in `src/app.test.ts`:
 *
 *   anonymous  GET /api/v1/does-not-exist  → 401, no `Allow`
 *   anonymous  GET /api/v1/patients        → 401
 *   token      GET /api/v1/does-not-exist  → 404
 *   token      POST /api/v1/patients       → 405 + `Allow`
 *
 * The alternative — matching the route table first and answering 404 to an
 * anonymous caller — turns the API into a route enumerator: probe each path, keep
 * the ones that answer 404 instead of 401, and you have the complete endpoint list
 * with its methods, without ever holding a token. Against a system where knowing
 * that `/api/v1/claims` exists is worth something, that trade is not worth the
 * convenience of a clearer error message during integration.
 *
 * The cost is that 404 and 405 are only visible to authenticated callers, and to the
 * tests. Both are still correct when they appear: `notFoundHandler` runs last, so a
 * caller who *is* authenticated always gets the precise answer for a wrong path or a
 * wrong method.
 *
 * ## Adding a module
 *
 * One line in the appropriate group, importing the module's public interface
 * (`patients.module.ts`) — never its `service.ts` or `repository.ts` (§4.3).
 *
 * ## What is deliberately not here
 *
 * `/healthz`, `/readyz` and `/metrics` are mounted in `app.ts`, outside the API
 * base path: they belong to the process, not to the versioned API, and a probe
 * that has to know a version prefix is a probe someone will eventually
 * misconfigure.
 */
import { Router } from "express";

import { env } from "../config/env.js";
import { tagMount } from "./middleware/instrumentation.js";
import { authenticate } from "./middleware/authenticate.js";
import { recordRoutes } from "./middleware/not-found.js";
import { requireTenant } from "./middleware/tenant.js";
import { authRouter } from "../modules/auth/auth.module.js";
import { onboardRouter } from "../modules/onboard/onboard.module.js";
import { patientsRouter } from "../modules/patients/patients.module.js";
import { appointmentsRouter } from "../modules/appointments/appointments.module.js";
import { encountersRouter } from "../modules/encounters/encounters.module.js";
import {
  admissionsRouter,
  bedsRouter,
  wardsRouter,
} from "../modules/inpatient/inpatient.module.js";
import {
  clinicalTasksRouter,
  fluidBalanceRouter,
  marRouter,
  specialEventsRouter,
  vitalReadingsRouter,
} from "../modules/nursing/nursing.module.js";
import {
  bedsOccupancyRouter,
  clinicsRouter,
  departmentsRouter,
  drugBatchesRouter,
  medicalHistoryRouter,
  referralCompaniesRouter,
  resourcesRouter,
} from "../modules/directory/directory.module.js";
import { laboratoryRouter } from "../modules/laboratory/laboratory.module.js";
import { bloodBankRouter } from "../modules/blood-bank/blood-bank.module.js";
import { imagingRouter } from "../modules/imaging/imaging.module.js";
import { drugsRouter, prescriptionsRouter } from "../modules/pharmacy/pharmacy.module.js";
import { proceduresRouter } from "../modules/procedures/procedures.module.js";
import { consumableRequestsRouter } from "../modules/consumables/consumables.module.js";
import {
  billingRouter,
  claimsRouter,
  invoicesRouter,
  writeOffsRouter,
} from "../modules/billing/billing.module.js";
import { feesRouter } from "../modules/fees/fees.module.js";
import { accountingRouter } from "../modules/accounting/accounting.module.js";
import { inventoryRouter } from "../modules/inventory/inventory.module.js";
import { paymentWebhookRouter, paymentsRouter } from "../modules/payments/payment.module.js";
import { physiotherapyRouter } from "../modules/physiotherapy/physiotherapy.module.js";
import { antenatalRouter } from "../modules/antenatal/antenatal.module.js";
import { medicalReportsRouter } from "../modules/medical-reports/medical-reports.module.js";
import { publicReferralsRouter, referralsRouter } from "../modules/referrals/referrals.module.js";
import { alertsRouter, dashboardRouter } from "../modules/dashboard/dashboard.module.js";
import { adminRouter, invitationsRouter } from "../modules/admin/admin.module.js";
import { attachmentsRouter } from "../modules/attachments/attachments.module.js";
import { metaRouter } from "./routes/meta.js";

/**
 * Mounts a module router under `path`, recording the prefix for metrics and logs.
 *
 * `tagMount` must be first: a handler that ends the request before it runs would
 * leave the request labelled `unmatched`.
 *
 * `recordRoutes` is what lets a wrong-method request answer 405 with an `Allow`
 * header. Express 5 does not keep a `use()` mount's path, so the prefix has to be
 * captured here, where it is still known. See `not-found.ts`.
 *
 * **The one rule this imposes on a module:** register its routes directly on the
 * router it returns, rather than nesting a second router inside it. A nested
 * router's own prefix cannot be recovered, so its routes would be recorded under
 * the outer prefix and the `Allow` header for them would be wrong.
 */
function mount(router: Router, path: string, handler: Router): void {
  recordRoutes(`${env.API_BASE_PATH}${path}`, handler);
  router.use(path, tagMount(path), handler);
}

export function rootRouter(): Router {
  const router = Router();

  /* ------------------------------------------------------------- public API */

  // Deployment introspection. `/config` authenticates itself — see metaRouter.
  mount(router, "/meta", metaRouter());

  // §9.1 identity. `/auth/login` and `/auth/refresh` are anonymous — a refresh
  // request presents a refresh token, not an access token, by definition — so the
  // module lives here and applies `authenticate` per route for the rest.
  mount(router, "/auth", authRouter());

  // First-time setup / hospital onboarding
  mount(router, "/onboard", onboardRouter());

  // §9.1 user onboarding. An invitee holds no account yet, so the invitation
  // token in the path is the credential and the module lives in the public
  // group. The token is single-use; the accept handler consumes it.
  mount(router, "/invitations", invitationsRouter());
  // Partner public referral form endpoint (shared link for submitting referrals)
  mount(router, "/public/referrals", publicReferralsRouter());
  // Provider callbacks authenticate themselves with the gateway signature,
  // not a bearer token. Keep this exact endpoint outside the tenant-auth group.
  mount(router, "/payments/gateway/webhook", paymentWebhookRouter());

  /* -------------------------------------------------------- authenticated API */

  /**
   * The authenticated group.
   *
   * `authenticate` before `requireTenant`: `authenticate` is what installs the
   * facility (from the token's `fac` claim), and `requireTenant` asserts it
   * happened. Reversed, every route would fail the assertion with a 500 that says
   * "mount authenticate first" — a helpful message for a wiring bug, but a wiring
   * bug the group mount makes impossible in the first place.
   *
   * Mounted at the API root with no prefix of its own, so a module's path in the
   * table below is the whole path a client sees.
   */
  const authenticated = Router();
  authenticated.use(authenticate, requireTenant);

  // ─── the mount table ─────────────────────────────────────────────────────────
  // A line goes live when its module's `*.module.ts` lands. The paths are fixed by
  // §1.2 and by the frontend's own `lib/api` calls; they are not negotiable here,
  // and nothing may be renamed to suit a route handler's convenience.
  //
  // §1.2 read surface, in build order — the module list below is complete; the
  // commented lines are the modules not yet built. The reference lists that
  // used to be §1.2 gaps — `/clinics`, `/departments`, `/resources`,
  // `/medical-history`, `/referral-companies`, `/drugs/batches` and
  // `/beds/occupancy` — are served by the `directory` module. The `pharmacy`
  // module now co-mounts `/drugs`
  // (its `/drugs` catalogue beside directory's `/drugs/batches`), and
  // `inpatient` co-mounts `/beds`; absorbing the two directory gap routes is
  // the recorded follow-up.
  //
  mount(authenticated, "/patients", patientsRouter());
  mount(authenticated, "/appointments", appointmentsRouter());
  mount(authenticated, "/encounters", encountersRouter());
  mount(authenticated, "/clinics", clinicsRouter());
  mount(authenticated, "/departments", departmentsRouter());
  mount(authenticated, "/resources", resourcesRouter());
  mount(authenticated, "/medical-history", medicalHistoryRouter());
  mount(authenticated, "/referral-companies", referralCompaniesRouter());
  mount(authenticated, "/drugs", drugBatchesRouter());
  // Pharmacy's drug catalogue is a deliberate co-mount on the same prefix:
  // directory's line above owns `/drugs/batches`, this one owns `GET /drugs`
  // itself — `recordRoutes` merges both registrations, so `Allow` stays
  // correct. Absorbing `/drugs/batches` is the recorded follow-up.
  mount(authenticated, "/drugs", drugsRouter());
  mount(authenticated, "/beds", bedsOccupancyRouter());
  // Inpatient's read surface. `/beds` is a deliberate co-mount: the line above
  // owns the `/beds/occupancy` gap endpoint, this one owns `/beds` itself —
  // `recordRoutes` merges both registrations, so `Allow` stays correct.
  mount(authenticated, "/wards", wardsRouter());
  mount(authenticated, "/beds", bedsRouter());
  mount(authenticated, "/admissions", admissionsRouter());
  // Nursing's read surface (task 7.6) — five read-only paths, `nursing:read`.
  mount(authenticated, "/vital-readings", vitalReadingsRouter());
  mount(authenticated, "/clinical-tasks", clinicalTasksRouter());
  mount(authenticated, "/mar", marRouter());
  mount(authenticated, "/fluid-balance", fluidBalanceRouter());
  mount(authenticated, "/special-events", specialEventsRouter());
  // Laboratory + imaging read surfaces (tasks 7.7 / 7.8) — one path each,
  // `lab:read` / `imaging:read`, plain `{ data }` lists keyed by `?patient=`.
  mount(authenticated, "/lab-requests", laboratoryRouter());
  mount(authenticated, "/blood-bank", bloodBankRouter());
  mount(authenticated, "/imaging-requests", imagingRouter());
  // Pharmacy's read surface (task 7.9) — `/prescriptions` plus the `/drugs`
  // catalogue (co-mounted above with directory's `/drugs/batches`), both
  // `pharmacy:read`, plain `{ data }` lists keyed by `?patient=`.
  mount(authenticated, "/prescriptions", prescriptionsRouter());
  // Procedures + consumables read surfaces (tasks 7.10 / 7.11) — one path
  // each, `procedures:read` / `consumables:read`, plain `{ data }` lists keyed
  // by `?patient=`.
  mount(authenticated, "/procedures", proceduresRouter());
  mount(authenticated, "/consumable-requests", consumableRequestsRouter());
  // Billing read surface (task 7.12) — three read-only paths, `billing:read`,
  // plain `{ data }` lists. `/billing` serves the charge queues (`?tab=`), and
  // `/invoices` and `/claims` the two ledgers; all three accept `?patient=`.
  mount(authenticated, "/billing", billingRouter());
  mount(authenticated, "/invoices", invoicesRouter());
  mount(authenticated, "/claims", claimsRouter());
  mount(authenticated, "/write-offs", writeOffsRouter());
  // Payments shares its ledger and writes under billing permissions; the
  // gateway callback above is the only unauthenticated route.
  mount(authenticated, "/payments", paymentsRouter());
  // Fees price list (task 10.12) — CRUD over the facility `FeeItem` catalogue
  // the billing write-path draws from. `GET` is `billing:read`; the mutations are
  // `billing:write`.
  mount(authenticated, "/fees", feesRouter());
  // Accounting (general ledger, P&L, trial balance, balance sheet) behind `billing:read`.
  mount(authenticated, "/accounting", accountingRouter());
  // Inventory (task 10.10) — the item catalogue, stores, suppliers, on-hand
  // levels and the append-only stock ledger, all under `inventory:*`.
  mount(authenticated, "/inventory", inventoryRouter());
  // Physiotherapy + antenatal + medical-reports + referrals read surfaces
  // (tasks 7.13 / 7.14 / 7.15 / 7.16) — one path each, `physiotherapy:read` /
  // `antenatal:read` / `medical_reports:read` / `referrals:read`, plain
  // `{ data }` lists. The first three accept `?patient=` (EMR id or UUID,
  // ADR-004); referrals carries no patient identity in the contract.
  mount(authenticated, "/physiotherapy", physiotherapyRouter());
  mount(authenticated, "/antenatal", antenatalRouter());
  mount(authenticated, "/medical-reports", medicalReportsRouter());
  mount(authenticated, "/referrals", referralsRouter());
  // Dashboard + alerts (task 8.x) — the KPI object, the sidebar queue depths
  // and the topbar alert feed; aggregated reads behind `dashboard:read`.
  mount(authenticated, "/dashboard", dashboardRouter());
  mount(authenticated, "/alerts", alertsRouter());
  // Admin (task 7.17) — staff, departments, user categories, roles and
  // permissions. Route-level guards split along `admin:manage_users` and
  // `admin:manage_roles`; the group has already applied `authenticate`.
  mount(authenticated, "/admin", adminRouter());
  mount(authenticated, "/attachments", attachmentsRouter());

  router.use(authenticated);

  return router;
}
