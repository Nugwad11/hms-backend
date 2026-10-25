/**
 * Outbound mail — one function, three drivers.
 *
 * The platform has exactly one job here: deliver a message. What a message *says*
 * lives in `templates.ts`, and which driver delivers it is configuration
 * (`MAIL_DRIVER`), not a code path a module chooses.
 *
 * ## Drivers
 *
 *   - `console` (default) — logs safe message metadata and sends nothing. This is
 *     the safe local default; invitation links are never written to logs.
 *   - `smtp` — nodemailer over `SMTP_*`. This is what Gmail uses
 *     (`smtp.gmail.com:587`, STARTTLS, an app password in `SMTP_PASSWORD`).
 *   - `ses` — **not implemented.** It is a recognised `MAIL_DRIVER` value in
 *     `env.ts` (so the key is documented), but sending throws rather than
 *     silently doing nothing. A mail driver that swallows send failures is worse
 *     than one that is absent: the invitation is never delivered and nobody
 *     learns why.
 *
 * The transport is created lazily and cached, so `console`/test runs never open
 * a socket and a long-lived process reuses one pooled connection. SMTP connection,
 * greeting, and socket waits are bounded to 15, 10, and 30 seconds respectively.
 */
import nodemailer, { type Transporter } from "nodemailer";

import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { InternalError } from "../errors/index.js";

/** One message. `html` is optional; `text` is always present and authoritative. */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}

export interface MailResult {
  driver: string;
  /** nodemailer's id when it has one; `null` for the console driver. */
  messageId: string | null;
  /** True only when an SMTP server accepted the message. */
  accepted: boolean;
}

let transporter: Transporter | null = null;

/** The configured `From: "Name <address>"` header. */
export function fromHeader(): string {
  return `${env.MAIL_FROM_NAME} <${env.MAIL_FROM_ADDRESS}>`;
}

function smtpTransport(): Transporter {
  if (transporter) return transporter;

  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    pool: env.SMTP_POOL,
    maxConnections: env.SMTP_MAX_CONNECTIONS,
    ...(env.SMTP_USER === undefined ? {} : { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } }),
  });
  return transporter;
}

function maskedRecipient(email: string): string {
  const separator = email.lastIndexOf("@");
  if (separator < 1) return "[redacted]";
  return `${email[0]}***${email.slice(separator)}`;
}

function smtpErrorFields(error: unknown): Record<string, string | number> {
  if (!(error instanceof Error)) return { errorName: "UnknownError" };

  const smtpError = error as Error & {
    code?: unknown;
    command?: unknown;
    responseCode?: unknown;
  };
  return {
    errorName: error.name,
    ...(typeof smtpError.code === "string" ? { errorCode: smtpError.code } : {}),
    ...(typeof smtpError.command === "string" ? { smtpCommand: smtpError.command } : {}),
    ...(typeof smtpError.responseCode === "number" ? { smtpResponseCode: smtpError.responseCode } : {}),
  };
}

interface SmtpDeliveryResult {
  messageId: string | null;
  acceptedCount: number;
  rejectedCount: number;
}

async function sendSmtp(message: MailMessage): Promise<SmtpDeliveryResult> {
  const info = await smtpTransport().sendMail({
    from: fromHeader(),
    to: message.to,
    subject: message.subject,
    text: message.text,
    ...(message.html === undefined ? {} : { html: message.html }),
    replyTo: message.replyTo ?? env.MAIL_REPLY_TO,
  });
  return {
    messageId: info.messageId ?? null,
    acceptedCount: info.accepted?.length ?? 0,
    rejectedCount: info.rejected?.length ?? 0,
  };
}

/**
 * Delivers one message using the configured driver.
 *
 * @throws `InternalError` when the driver is unusable (missing SMTP host, the
 *   unimplemented `ses` driver, or a transport failure). The invitation flow
 *   reports delivery failures rather than pretending the mail went out.
 */
export async function sendMail(message: MailMessage): Promise<MailResult> {
  switch (env.MAIL_DRIVER) {
    case "console": {
      logger.info(
        {
          to: maskedRecipient(message.to),
          subject: message.subject,
          driver: "console",
          outcome: "not_sent",
          requestId: currentContext()?.requestId ?? "no-request",
        },
        "mail skipped (MAIL_DRIVER=console)",
      );
      return { driver: "console", messageId: null, accepted: false };
    }

    case "smtp": {
      const context = currentContext();
      const startedAt = performance.now();
      const logContext = {
        event: "mail.delivery",
        requestId: context?.requestId ?? "no-request",
        recipient: maskedRecipient(message.to),
        driver: "smtp",
        host: env.SMTP_HOST ?? "[missing]",
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
      };
      if (!env.SMTP_HOST) {
        logger.error({ ...logContext, outcome: "failed", reason: "missing_smtp_host" }, "invitation email configuration failed");
        throw new InternalError(
          "The staff account was created, but its invitation email could not be sent. Configure SMTP, then use Resend invitation.",
          { code: "mail_delivery_failed" },
        );
      }
      logger.info({ ...logContext, outcome: "started" }, "invitation email delivery started");
      let info: SmtpDeliveryResult;
      try {
        info = await sendSmtp(message);
      } catch (error) {
        logger.error(
          {
            ...logContext,
            ...smtpErrorFields(error),
            outcome: "failed",
            durationMs: Math.round(performance.now() - startedAt),
          },
          "invitation email delivery failed",
        );
        throw new InternalError(
          "The staff account was created, but email delivery could not be confirmed. Check the mail logs, then use Resend invitation.",
          { code: "mail_delivery_failed" },
        );
      }
      const durationMs = Math.round(performance.now() - startedAt);
      if (info.acceptedCount === 0 || info.rejectedCount > 0) {
        logger.error(
          {
            ...logContext,
            outcome: "rejected",
            durationMs,
            acceptedCount: info.acceptedCount,
            rejectedCount: info.rejectedCount,
          },
          "SMTP did not accept the invitation recipient",
        );
        throw new InternalError(
          "The staff account was created, but email delivery could not be confirmed. Check the mail logs, then use Resend invitation.",
          { code: "mail_delivery_failed" },
        );
      }
      logger.info(
        {
          ...logContext,
          outcome: "accepted",
          durationMs,
          messageId: info.messageId ?? null,
          acceptedCount: info.acceptedCount,
          rejectedCount: info.rejectedCount,
        },
        "SMTP server accepted invitation email",
      );
      return { driver: "smtp", messageId: info.messageId, accepted: true };
    }

    case "ses":
      throw new InternalError(
        "MAIL_DRIVER=ses is not implemented. Use 'smtp' (e.g. Gmail) or 'console'.",
      );

    default: {
      // `env.MAIL_DRIVER` is a closed enum, so this is unreachable; the
      // exhaustiveness check is what keeps it that way if a value is added.
      const exhaustive: never = env.MAIL_DRIVER;
      throw new InternalError(`Unsupported MAIL_DRIVER: ${String(exhaustive)}`);
    }
  }
}

export function closeMailer(): void {
  if (transporter) {
    transporter.close?.();
    transporter = null;
  }
}
