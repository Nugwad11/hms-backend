/**
 * Mail templates.
 *
 * Every template returns a complete `MailMessage` — subject, text and HTML — so
 * the calling module never composes a message body itself. The text part is the
 * authoritative one: a client that renders no HTML still gets a usable, clickable
 * link, and any value interpolated here is escaped for the HTML part.
 *
 * ## Escaping
 *
 * `facilityName`, the inviter's name and the personal note are all
 * caller-supplied strings. Interpolating them into HTML unescaped would let a
 * facility name containing `<script>` inject markup into an email an
 * administrator opens — so `escapeHtml` is applied to every one. The URL is
 * escaped too, because `encodeURIComponent` output is safe but a hand-built path
 * is not guaranteed to be.
 */
import { env } from "../../config/env.js";
import type { MailMessage } from "./mailer.js";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

export interface InvitationEmailInput {
  to: string;
  firstName: string;
  lastName: string;
  facilityName: string;
  /** Who sent the invitation, for the "invited by" line. */
  inviterName: string;
  /** Role names as the invitee will hold them, e.g. ["Doctor"]. */
  roleNames: readonly string[];
  departmentName: string;
  /** Full, absolute accept URL including the one-time token. */
  acceptUrl?: string;
  /** Unique one-time password that must be changed after the first login. */
  temporaryPassword?: string;
  expiresAt?: Date;
  /** Optional personal note from the inviter. */
  message?: string | undefined;
}

/**
 * Staff onboarding is either an invitation link or a unique temporary password.
 */
export function invitationEmail(input: InvitationEmailInput): MailMessage {
  const fullName = `${input.firstName} ${input.lastName}`.trim();
  const expiry = input.expiresAt?.toUTCString();
  const roles = input.roleNames.length > 0 ? input.roleNames.join(", ") : "your assigned role";
  const note = input.message?.trim();

  const text = [
    `Hello ${fullName},`,
    "",
    `You have been registered as a staff member at ${input.facilityName} on ${env.APP_NAME}.`,
    "",
    `Role(s): ${roles}`,
    `Department: ${input.departmentName}`,
    ...(note ? ["", `Note from administrator:`, note] : []),
    "",
    ...(input.temporaryPassword
      ? [
          "Sign in with your work email and this temporary password:",
          input.temporaryPassword,
          "",
          "You must choose a new password immediately after your first sign-in. Do not share this temporary password.",
        ]
      : [
          "Please set your password and activate your account:",
          input.acceptUrl ?? "",
          "",
          `This link expires on ${expiry ?? "the date shown in the invitation"}. If it expires, ask an administrator to resend your activation link.`,
        ]),
    "",
    `If you were not expecting this registration, you can contact your hospital administrator.`,
  ].join("\n");

  const html = [
    `<p>Hello ${escapeHtml(fullName)},</p>`,
    `<p>You have been registered as a staff member at ` +
      `<strong>${escapeHtml(input.facilityName)}</strong> on ${escapeHtml(env.APP_NAME)}.</p>`,
    "<ul>",
    `<li><strong>Role(s):</strong> ${escapeHtml(roles)}</li>`,
    `<li><strong>Department:</strong> ${escapeHtml(input.departmentName)}</li>`,
    "</ul>",
    ...(note ? [`<blockquote>${escapeHtml(note)}</blockquote>`] : []),
    ...(input.temporaryPassword
      ? [
          `<p>Sign in with your work email and this temporary password:</p>`,
          `<p><strong>${escapeHtml(input.temporaryPassword)}</strong></p>`,
          "<p>You must choose a new password immediately after your first sign-in. Do not share this temporary password.</p>",
        ]
      : [
          `<p><a href="${escapeHtml(input.acceptUrl ?? "")}">Set your password and activate your account</a></p>`,
          `<p>This link expires on ${escapeHtml(expiry ?? "the date shown in the invitation")}. If it expires, ask an administrator to resend your activation link.</p>`,
        ]),
    `<p style="color:#666">If you were not expecting this registration, you can contact your hospital administrator.</p>`,
  ].join("\n");

  return {
    to: input.to,
    subject: input.temporaryPassword
      ? `Your temporary ${env.APP_NAME} sign-in details`
      : `Welcome to ${input.facilityName} - Set your password`,
    text,
    html,
  };
}

/**
 * Builds the absolute accept-invitation URL the email links to.
 *
 * The token is a URL path segment, so it is percent-encoded. `FRONTEND_URL` is
 * validated as a URL in `env.ts`, and any trailing slash is trimmed so the path
 * is not doubled.
 */
export function acceptInvitationUrl(token: string): string {
  const base = env.FRONTEND_URL.replace(/\/+$/, "");
  return `${base}/accept-invitation?token=${encodeURIComponent(token)}`;
}
