/**
 * Onboard — service.
 *
 * Handles initial hospital setup and bootstrap if no facility exists yet,
 * or adds a new facility with an administrator account.
 */
import { ALL_PERMISSIONS } from "../../config/constants.js";
import { hashPassword } from "../../platform/auth/crypto.js";
import { SYSTEM_ROLES } from "../../platform/auth/rbac.js";
import { rawPrisma } from "../../platform/db/prisma.js";
import { newId } from "../../shared/ids.js";
import { ConflictError } from "../../platform/errors/index.js";
import type { IssuedSession } from "../auth/schemas.js";
import { login, type AuthRequestContext } from "../auth/service.js";
import type { OnboardInput, OnboardStatusWire } from "./schemas.js";

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `hospital-${Math.random().toString(36).slice(2, 8)}`;
}

export async function getOnboardStatus(): Promise<OnboardStatusWire> {
  const facilityCount = await rawPrisma.facility.count();
  if (facilityCount === 0) {
    return { isConfigured: false };
  }
  const firstFacility = await rawPrisma.facility.findFirst({
    select: { name: true, slug: true },
  });
  return {
    isConfigured: true,
    hospitalName: firstFacility?.name ?? undefined,
    hospitalSlug: firstFacility?.slug ?? undefined,
  };
}

export async function bootstrapPermissionsAndRoles(tx = rawPrisma): Promise<Map<string, string>> {
  const idByKey = new Map<string, string>();

  // 1. Permissions catalogue
  for (const key of ALL_PERMISSIONS) {
    const idx = key.indexOf(":");
    const module = idx === -1 ? key : key.slice(0, idx);
    const action = idx === -1 ? key : key.slice(idx + 1);

    const row = await tx.permission.upsert({
      where: { key },
      update: { module, action },
      create: {
        id: newId(),
        key,
        module,
        action,
        description: `Permission grant for ${key}`,
      },
      select: { id: true },
    });
    idByKey.set(key, row.id);
  }

  // 2. Global system roles (facilityId is null for system role templates)
  for (const role of Object.values(SYSTEM_ROLES)) {
    const existing = await tx.role.findFirst({
      where: { key: role.key, facilityId: null },
      select: { id: true },
    });

    const row =
      existing ??
      (await tx.role.create({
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
      await tx.role.update({
        where: { id: row.id },
        data: { name: role.name, description: role.description, isSystem: true },
      });
    }

    await tx.rolePermission.deleteMany({ where: { roleId: row.id } });
    const grants = role.permissions
      .map((k) => idByKey.get(k))
      .filter((id): id is string => id !== undefined);

    await tx.rolePermission.createMany({
      data: grants.map((permissionId) => ({ roleId: row.id, permissionId })),
      skipDuplicates: true,
    });

    idByKey.set(role.key, row.id);
  }

  return idByKey;
}

export async function setupHospital(
  input: OnboardInput,
  ctx: AuthRequestContext,
): Promise<{ session: IssuedSession; facilityId: string }> {
  // Check if system already configured
  const existingCount = await rawPrisma.facility.count();
  if (existingCount > 0) {
    throw new ConflictError(
      "The hospital system has already been configured. Please log in using your administrator credentials.",
    );
  }

  const slug = input.hospitalSlug ? input.hospitalSlug.trim().toLowerCase() : slugify(input.hospitalName);

  // Check email
  const existingUser = await rawPrisma.user.findFirst({
    where: { email: input.adminEmail.trim().toLowerCase() },
  });
  if (existingUser) {
    throw new ConflictError("A user with this email address already exists.");
  }

  const facilityId = newId();
  const userId = newId();
  const passwordHash = await hashPassword(input.adminPassword);

  const initialSettings = {
    branding: {
      primaryColor: input.primaryColor,
      accentColor: input.accentColor,
      hospitalName: input.hospitalName,
      logoUrl: input.logoUrl ?? null,
    },
    contact: {
      phone: input.phone ?? null,
      email: input.email ?? null,
      address: input.address ?? null,
    },
    staffIdFormat: {
      enabled: true,
      prefix: "STF",
      separator: "-",
      includeYear: false,
      yearFormat: "YYYY",
      padding: 4,
      nextNumber: 2,
    },
  };

  await rawPrisma.$transaction(async (tx) => {
    // 1. Ensure permissions and system roles exist
    const roleIdByKey = await bootstrapPermissionsAndRoles(tx as typeof rawPrisma);

    // 2. Create the Facility
    await tx.facility.create({
      data: {
        id: facilityId,
        slug,
        name: input.hospitalName.trim(),
        country: input.country,
        timezone: input.timezone,
        currency: input.currency,
        phone: input.phone ?? null,
        email: input.email ?? null,
        address: input.address ?? null,
        logoUrl: input.logoUrl ?? null,
        active: true,
        settings: initialSettings,
      },
    });

    // 3. Create the Super Administrator user
    await tx.user.create({
      data: {
        id: userId,
        email: input.adminEmail.trim().toLowerCase(),
        passwordHash,
        firstName: input.adminFirstName.trim(),
        lastName: input.adminLastName.trim(),
        status: "Active",
        title: "Administrator",
        mustChangePassword: false,
        mfaEnabled: false,
        emailVerifiedAt: new Date(),
      },
    });

    // 4. Link user to facility
    await tx.userFacility.create({
      data: {
        id: newId(),
        userId,
        facilityId,
        isDefault: true,
        active: true,
        staffNumber: "STF-0001",
      },
    });

    // 5. Grant Admin Role
    const adminRoleId = roleIdByKey.get("admin") ?? (await tx.role.findFirstOrThrow({ where: { key: "admin", facilityId: null } })).id;
    await tx.userRole.create({
      data: {
        userId,
        roleId: adminRoleId,
      },
    });
  });

  // Login immediately to issue session and cookies
  return login(
    {
      email: input.adminEmail.trim().toLowerCase(),
      password: input.adminPassword,
      facility: slug,
      remember: true,
    },
    ctx,
  );
}
