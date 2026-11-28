// Outgoing email through Cloudflare Email Service (INFRASTRUCTURE.md → Email setup).

export interface EmailEnv {
  EMAIL: SendEmail;
  /** Set to "1" in .dev.vars to print emails to the console instead of sending them. */
  DEV_LOG_EMAIL?: string;
}

export const FROM = { email: "noreply@revolutiongame.com", name: "Revolution Game" };

export class EmailError extends Error {
  /** True when Cloudflare refused this recipient (e.g. not a verified address on the Free plan). */
  constructor(message: string, readonly recipientRefused: boolean) {
    super(message);
  }
}

const REFUSED_CODES = new Set(["E_RECIPIENT_NOT_ALLOWED", "E_RECIPIENT_PLAN_RESTRICTED", "E_RECIPIENT_SUPPRESSED"]);

export async function sendEmail(env: EmailEnv, to: string, subject: string, text: string, html: string) {
  if (env.DEV_LOG_EMAIL === "1") {
    console.log(`[dev email] to=${to} subject=${subject}\n${text}`);
    return;
  }
  try {
    await env.EMAIL.send({ to, from: FROM, subject, text, html });
  } catch (err) {
    const code = (err as { code?: string }).code ?? "";
    console.error("email send failed", code, (err as Error).message);
    throw new EmailError(code || (err as Error).message, REFUSED_CODES.has(code));
  }
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The one-time code email. `intro` is a short plain sentence, e.g. "Here is your login code." */
export function codeEmail(code: string, intro: string) {
  const text = `${intro}\n\n${code}\n\nIt expires in 10 minutes. If you didn't ask for this, you can ignore this email.\n\nRevolution Game\nhttps://revolutiongame.com`;
  const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
<p>${escape(intro)}</p>
<p style="font:700 2rem/1.2 ui-monospace,monospace;letter-spacing:.25em">${code}</p>
<p>It expires in 10 minutes. If you didn't ask for this, you can ignore this email.</p>
<p style="color:#777">Revolution Game · <a href="https://revolutiongame.com">revolutiongame.com</a></p>
</body></html>`;
  return { text, html };
}
