/**
 * Outbound mail — one function, three drivers.
 *
 * The platform has exactly one job here: deliver a message. What a message *says*
 * lives in `templates.ts`, and which driver delivers it is configuration
 * (`MAIL_DRIVER`), not a code path a module chooses.
 *
 * ## Drivers
 *
 *   - `console` (default) — writes the message to the log and sends nothing. This
 *     is the safe local default: a developer running the API without SMTP
 *     credentials still sees the invitation link, and no half-configured
 *     deployment accidentally mails a real patient or staff member.
 *   - `smtp` — nodemailer over `SMTP_*`. This is what Gmail uses
 *     (`smtp.gmail.com:587`, STARTTLS, an app password in `SMTP_PASSWORD`).
 *   - `ses` — **not implemented.** It is a recognised `MAIL_DRIVER` value in
 *     `env.ts` (so the key is documented), but sending throws rather than
 *     silently doing nothing. A mail driver that swallows send failures is worse
 *     than one that is absent: the invitation is never delivered and nobody
 *     learns why.
 *
 * The transport is created lazily and cached, so `console`/test runs never open
 * a socket and a long-lived process reuses one pooled connection.
 */
import nodemailer, { type Transporter } from "nodemailer";

import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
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
    pool: env.SMTP_POOL,
    maxConnections: env.SMTP_MAX_CONNECTIONS,
    ...(env.SMTP_USER === undefined ? {} : { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } }),
  });
  return transporter;
}

/**
 * Delivers one message using the configured driver.
 *
 * @throws `InternalError` when the driver is unusable (missing SMTP host, the
 *   unimplemented `ses` driver, or a transport failure). The caller decides
 *   whether that is fatal — the invitation flow audits the failure and reports a
 *   problem rather than pretending the mail went out.
 */
export async function sendMail(message: MailMessage): Promise<MailResult> {
  switch (env.MAIL_DRIVER) {
    case "console": {
      // Deliberately not logger.info({ ...message }): the text body may carry a
      // one-time link. It is logged at debug under an explicit key so an operator
      // has to opt in (LOG_LEVEL=debug) to see it, and it never lands at info in
      // a production log.
      logger.debug(
        { to: message.to, subject: message.subject, text: message.text },
        "mail (console driver)",
      );
      // The visible line carries the subject only — enough to know a mail *would*
      // have gone out without printing its body at the default level.
      logger.info({ to: message.to, subject: message.subject }, "mail skipped (MAIL_DRIVER=console)");
      return { driver: "console", messageId: null };
    }

    case "smtp": {
      if (!env.SMTP_HOST) {
        throw new InternalError("MAIL_DRIVER=smtp but SMTP_HOST is not set.");
      }
      const info = await smtpTransport().sendMail({
        from: fromHeader(),
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html === undefined ? {} : { html: message.html }),
        replyTo: message.replyTo ?? env.MAIL_REPLY_TO,
      });
      return { driver: "smtp", messageId: info.messageId ?? null };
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
