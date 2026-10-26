/**
 * Medical-reports HTTP contract tests.
 *
 * The §1.2 medical-reports read route runs over the real router. The gate
 * checks assert the *group* decisions (anonymous → 401, wrong permission →
 * 403, wrong method → 405 + `Allow`, malformed `?patient=` → 422), which is
 * what proves no route registered itself outside `medical_reports:read` or
 * forgot its `validate`. The wire tests then check only what the socket adds
 * over the service suite: that the shape the contract promises is the shape
 * that leaves it, and that another facility's list stays invisible.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import { data, problem } from "../../../test-support/http.js";
import {
  db,
  fakeMedicalReport,
  fakeMedicalReportNote,
  fakeMembership,
  fakePatient,
  fakeReferralCompany,
  fakeSession,
  fakeUser,
  type FakeUser,
} from "../../../test-support/fake-db.js";

vi.mock("../../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const PATH = "/api/v1/medical-reports";

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
});

/** A user whose only grant is `permission`. */
function staffFor(permission: string): FakeUser {
  return fakeUser({
    id: "u-1",
    email: "alice@meridian.example",
    passwordHash,
    roleBindings: [
      {
        role: {
          id: "role-1",
          key: "staff",
          rolePermissions: [{ permission: { key: permission } }],
        },
      },
    ],
  });
}

/** A bearer token for `user` at `FAC_1`, `pv` matching its seeded permissions. */
function bearerFor(user: FakeUser, sessionId: string): Promise<string> {
  const roleKeys = user.roleBindings.flatMap((b) => (b.role ? [b.role.key] : []));
  const granted = user.roleBindings.flatMap((b) =>
    (b.role?.rolePermissions ?? []).map((rp) => rp.permission.key),
  );
  const permissions = resolvePermissions(roleKeys, granted);
  return issueAccessToken({
    sub: user.id,
    fac: FAC_1,
    sid: sessionId,
    rol: roleKeys,
    pv: permissionFingerprint(permissions),
    email: user.email,
    name: `${user.firstName} ${user.lastName}`,
  });
}

/** A valid logged-in session for a user at `FAC_1`. */
function login(user: FakeUser, sessionId = SESSION_ID) {
  const session = fakeSession({ id: sessionId, userId: "u-1", facilityId: FAC_1 });
  db.reset({
    users: [user],
    memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
    sessions: [session],
  });
  return { user, session };
}

/** Seeds the medical-reports support cast at `FAC_1`: a `medical_reports:read` user and the patient. */
function seedReports() {
  const { user, session } = login(staffFor("medical_reports:read"));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------ the shared gate */

describe("GET /api/v1/medical-reports", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(PATH);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without medical_reports:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 405 with Allow for a method the route never registers", async () => {
    const { user, session } = seedReports();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).delete(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
    expect(res.get("Allow")).toContain("POST");
  });

  it("creates a report request for a selected patient with the write permission", async () => {
    const user = staffFor("medical_reports:write");
    const { session } = login(user);
    db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(PATH)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        patient: "EMR/16/05/0001",
        businessCentre: "Occupational Health",
        medicalExam: "Pre-employment medical examination",
        requestNote: "Employer clearance requested",
      });

    expect(res.status).toBe(201);
    expect(data<{
      id: string;
      patientEmrId: string;
      patientName: string;
      state: string;
      requestNote: string;
    }>(res)).toMatchObject({
      id: expect.stringMatching(/^MR\/\d{2}\/\d{2}\/\d{4}$/),
      patientEmrId: "EMR/16/05/0001",
      patientName: "Amara Okonkwo",
      state: "Open",
      requestNote: "Employer clearance requested",
    });
    expect(db.state.medicalReports).toHaveLength(1);
    expect(db.state.audit).toHaveLength(1);
  });

  it("requires medical_reports:write to create requests", async () => {
    const { user, session } = seedReports();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .post(PATH)
      .set("Authorization", `Bearer ${bearer}`)
      .send({
        patient: "EMR/16/05/0001",
        businessCentre: "Occupational Health",
        medicalExam: "Pre-employment medical examination",
      });

    expect(res.status).toBe(403);
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedReports();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${PATH}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* ------------------------------------------------------------------- wire */

describe("GET /api/v1/medical-reports (wire)", () => {
  it("returns the report list with the business-id id, resolved company and nested notes", async () => {
    const { user, session } = seedReports();
    db.state.referralCompanies.push(fakeReferralCompany({ facilityId: FAC_1 }));
    db.state.medicalReports.push(
      fakeMedicalReport({ facilityId: FAC_1, referralCompanyId: "ref-1" }),
    );
    db.state.medicalReportNotes.push(fakeMedicalReportNote({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    // Clinical lists are per-request state: `ok()` marks them uncacheable.
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "MR/16/05/0601",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        businessCentre: "Occupational Health",
        medicalExam: "Pre-employment medical examination",
        requestNote: "Employment clearance requested by employer",
        referredBy: "Human Resources, Lakeside",
        referralCompany: "Lakeside Medical Centre",
        state: "Open",
        notes: [
          {
            // The note's row UUID — not the mock's `MRN-1` placeholder.
            id: "mrn-1",
            body: "Patient has established chronic kidney disease, stage 4. Unable to resume previous occupation.",
            at: "2016-05-02T14:30:00.000Z",
          },
        ],
        requestedAt: "2016-05-03T10:00:00.000Z",
      },
    ]);
  });

  it("keeps another facility's reports off the list", async () => {
    const { user, session } = seedReports();
    db.state.medicalReports.push(
      fakeMedicalReport({ facilityId: FAC_1 }),
      fakeMedicalReport({ id: "mr-2", reportId: "MR/16/05/0602", facilityId: "fac-2" }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string }>>(res).map((r) => r.id)).toEqual(["MR/16/05/0601"]);
  });
});