/**
 * Meridian HMS — database seed (guide.md Appendix B).
 *
 * This pass seeds the **identity and tenancy** layer, which is what the
 * frontend needs to sign in and run the auth flow against a live API:
 *
 *   1. the tenant `Facility`
 *   2. the global `Permission` catalogue
 *   3. the seven built-in `Role` bundles + their `RolePermission` grants
 *   4. the demo staff `User` rows, their `UserFacility` membership and `UserRole`
 *
 * Clinical demo rows (patients, appointments, beds, …) are deliberately deferred
 * to a later pass; the dashboard therefore reports zeros until they are seeded.
 * Reproducing the mock dataset is tracked under guide.md Appendix B.4.
 *
 * Every write goes through `rawPrisma` — the un-extended client. The connecting
 * role carries `BYPASSRLS` (migration 0004), so the seed sees every row and is
 * not filtered by the tenant policies. It is idempotent: safe to re-run.
 */
import { ALL_PERMISSIONS } from "../src/config/constants.js";
import { env, isProduction } from "../src/config/env.js";
import { hashPassword } from "../src/platform/auth/crypto.js";
import { SYSTEM_ROLES, isPrivileged } from "../src/platform/auth/rbac.js";
import { rawPrisma } from "../src/platform/db/prisma.js";
import { newId } from "../src/shared/ids.js";

const FACILITY_SLUG = "meridian-general";

/** `emergency_override` has no `module:action` separator; give it a self-module. */
function moduleActionOf(key: string): { module: string; action: string } {
  const idx = key.indexOf(":");
  if (idx === -1) return { module: key, action: key };
  return { module: key.slice(0, idx), action: key.slice(idx + 1) };
}

/* --------------------------------------------------------------- facility */

async function seedFacility(): Promise<string> {
  const facility = await rawPrisma.facility.upsert({
    where: { slug: FACILITY_SLUG },
    update: { name: env.SEED_DEMO_FACILITY_NAME, active: true },
    create: {
      id: newId(),
      slug: FACILITY_SLUG,
      name: env.SEED_DEMO_FACILITY_NAME,
      country: env.DEFAULT_COUNTRY,
      timezone: env.DEFAULT_TIMEZONE,
      currency: env.DEFAULT_CURRENCY,
      active: true,
    },
    select: { id: true },
  });
  return facility.id;
}

/* ------------------------------------------------------------ permissions */

async function seedPermissions(): Promise<Map<string, string>> {
  const idByKey = new Map<string, string>();
  for (const key of ALL_PERMISSIONS) {
    const { module, action } = moduleActionOf(key);
    const privilege = isPrivileged(key);
    const permission = await rawPrisma.permission.upsert({
      where: { key },
      update: { module, action, isPrivileged: privilege },
      create: { id: newId(), key, module, action, isPrivileged: privilege },
      select: { id: true },
    });
    idByKey.set(key, permission.id);
  }
  return idByKey;
}

/* ------------------------------------------------------------------ roles */

async function seedRoles(permissionIdByKey: Map<string, string>): Promise<Map<string, string>> {
  const idByKey = new Map<string, string>();
  for (const role of Object.values(SYSTEM_ROLES)) {
    // System templates carry a NULL facilityId, so the compound `@@unique`
    // cannot be used as an upsert key (Postgres treats NULLs as distinct).
    const existing = await rawPrisma.role.findFirst({
      where: { key: role.key, facilityId: null },
      select: { id: true },
    });

    const row =
      existing ??
      (await rawPrisma.role.create({
        data: {
          id: newId(),
          facilityId: null,
          key: role.key,
          name: role.name,
          description: role.description,
          isSystem: true,
        },
        select: { id: true },
      }));

    if (existing) {
      await rawPrisma.role.update({
        where: { id: row.id },
        data: { name: role.name, description: role.description, isSystem: true },
      });
    }

    // Permissions are a set, so the simplest idempotent shape is replace-all.
    await rawPrisma.rolePermission.deleteMany({ where: { roleId: row.id } });
    const grants = role.permissions
      .map((key) => permissionIdByKey.get(key))
      .filter((id): id is string => id !== undefined);
    await rawPrisma.rolePermission.createMany({
      data: grants.map((permissionId) => ({ roleId: row.id, permissionId })),
      skipDuplicates: true,
    });

    idByKey.set(role.key, row.id);
  }
  return idByKey;
}

/* -------------------------------------------------------------- demo users */

interface DemoUserSpec {
  role: keyof typeof SYSTEM_ROLES;
  email: string | undefined;
  firstName: string;
  lastName: string;
  title?: string;
  speciality?: string;
  staffNumber: string;
}

const DEMO_USERS: readonly DemoUserSpec[] = [
  {
    role: "admin",
    email: env.SEED_ADMIN_EMAIL,
    firstName: "System",
    lastName: "Administrator",
    staffNumber: "STF-0001",
  },
  {
    role: "doctor",
    email: env.SEED_DOCTOR_EMAIL,
    firstName: "Amara",
    lastName: "Okonkwo",
    title: "Dr.",
    speciality: "General Outpatient (GOPD)",
    staffNumber: "STF-0002",
  },
  {
    role: "nurse",
    email: env.SEED_NURSE_EMAIL,
    firstName: "Ngozi",
    lastName: "Udu",
    title: "Nurse",
    staffNumber: "STF-0003",
  },
  {
    role: "lab_technician",
    email: env.SEED_LAB_EMAIL,
    firstName: "Laboratory",
    lastName: "Scientist",
    staffNumber: "STF-0004",
  },
  {
    role: "pharmacist",
    email: env.SEED_PHARMACIST_EMAIL,
    firstName: "Pharmacy",
    lastName: "Pharmacist",
    staffNumber: "STF-0005",
  },
  {
    role: "billing_officer",
    email: env.SEED_BILLING_EMAIL,
    firstName: "Billing",
    lastName: "Officer",
    staffNumber: "STF-0006",
  },
];

async function seedDemoUsers(facilityId: string, roleIdByKey: Map<string, string>): Promise<number> {
  const adminHash = await hashPassword(env.SEED_ADMIN_PASSWORD ?? "");
  const demoHash = await hashPassword(env.SEED_DEMO_PASSWORD ?? "");
  // Guide B.3: a production seed forces a password change on first login. In
  // development the accounts are Active immediately so the flow can be tested.
  const mustChangePassword = isProduction;

  let created = 0;
  for (const spec of DEMO_USERS) {
    if (!spec.email) continue;
    const email = spec.email.trim().toLowerCase();
    const passwordHash = spec.role === "admin" ? adminHash : demoHash;

    const user = await rawPrisma.user.upsert({
      where: { email },
      update: {
        firstName: spec.firstName,
        lastName: spec.lastName,
        status: "Active",
        passwordHash,
        deletedAt: null,
        mustChangePassword,
        ...(spec.title === undefined ? {} : { title: spec.title }),
        ...(spec.speciality === undefined ? {} : { speciality: spec.speciality }),
      },
      create: {
        id: newId(),
        email,
        passwordHash,
        firstName: spec.firstName,
        lastName: spec.lastName,
        status: "Active",
        mustChangePassword,
        emailVerifiedAt: new Date(),
        ...(spec.title === undefined ? {} : { title: spec.title }),
        ...(spec.speciality === undefined ? {} : { speciality: spec.speciality }),
      },
      select: { id: true },
    });

    const membership = await rawPrisma.userFacility.findUnique({
      where: { userId_facilityId: { userId: user.id, facilityId } },
      select: { id: true },
    });
    if (membership) {
      await rawPrisma.userFacility.update({
        where: { id: membership.id },
        data: { active: true, isDefault: true, staffNumber: spec.staffNumber },
      });
    } else {
      await rawPrisma.userFacility.create({
        data: {
          id: newId(),
          userId: user.id,
          facilityId,
          isDefault: true,
          active: true,
          staffNumber: spec.staffNumber,
        },
      });
    }

    const roleId = roleIdByKey.get(spec.role);
    if (roleId) {
      await rawPrisma.userRole.upsert({
        where: { userId_roleId: { userId: user.id, roleId } },
        update: {},
        create: { userId: user.id, roleId },
      });
    }
    created += 1;
  }
  return created;
}

/* ------------------------------------------------------------------- main */

async function main(): Promise<void> {
  const facilityId = await seedFacility();
  const permissionIdByKey = await seedPermissions();
  const roleIdByKey = await seedRoles(permissionIdByKey);

  if (!env.SEED_DEMO_DATA) {
    console.log("SEED_DEMO_DATA=false — seeded reference data only; demo staff skipped.");
    return;
  }

  const users = await seedDemoUsers(facilityId, roleIdByKey);
  console.log(
    `Seed complete: facility "${env.SEED_DEMO_FACILITY_NAME}", ` +
      `${permissionIdByKey.size} permissions, ${roleIdByKey.size} roles, ${users} demo users.`,
  );
}

void main()
  .catch((error: unknown) => {
    console.error("Seed failed:", error);
    process.exitCode = 1;
  })
  .finally(() => {
    void rawPrisma.$disconnect();
  });
