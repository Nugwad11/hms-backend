import { z } from "zod";

export const onboardSchema = z
  .object({
    // Hospital / Facility details
    hospitalName: z.string().trim().min(2).max(120),
    hospitalSlug: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must contain only lowercase alphanumeric characters and hyphens")
      .optional(),
    country: z.string().trim().min(2).max(60).default("Nigeria"),
    timezone: z.string().trim().min(2).max(60).default("Africa/Lagos"),
    currency: z.string().trim().min(2).max(10).default("NGN"),
    phone: z.string().trim().max(30).optional(),
    email: z.string().trim().email().optional(),
    address: z.string().trim().max(250).optional(),

    // Branding / Customization
    primaryColor: z
      .string()
      .trim()
      .regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/, "Must be a valid hex color code (e.g. #206b6d)")
      .default("#206b6d"),
    accentColor: z
      .string()
      .trim()
      .regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/, "Must be a valid hex color code (e.g. #0c1416)")
      .default("#0c1416"),
    logoUrl: z.string().trim().url().optional(),

    // Admin account details
    adminFirstName: z.string().trim().min(1).max(60),
    adminLastName: z.string().trim().min(1).max(60),
    adminEmail: z.string().trim().min(3).max(320).email(),
    adminPassword: z.string().min(8, "Password must be at least 8 characters long"),
  })
  .strict();

export type OnboardInput = z.infer<typeof onboardSchema>;

export interface OnboardStatusWire {
  isConfigured: boolean;
  hospitalName?: string | undefined;
  hospitalSlug?: string | undefined;
}
