import { logger } from '../config/logger.js';

/**
 * OktaConnector
 * Performs real Okta API calls for IT automation actions.
 * Priority: 1. Real Okta REST API (OKTA_API_TOKEN + OKTA_DOMAIN) → 2. Dry-run log
 *
 * Required env vars:
 *   OKTA_DOMAIN   e.g. dev-12345678.okta.com
 *   OKTA_API_TOKEN  SSWS token from Okta Admin → Security → API → Tokens
 */
export class OktaConnector {
  private get domain(): string | undefined { return process.env.OKTA_DOMAIN?.trim(); }
  private get token(): string | undefined { return process.env.OKTA_API_TOKEN?.trim(); }
  private get useRealHttp(): boolean {
    return !!this.domain && !!this.token && process.env.MOCK_MODE !== 'true';
  }

  private headers() {
    return {
      Authorization: `SSWS ${this.token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
  }

  /**
   * Find a user by email in Okta.
   */
  public async findUser(email: string): Promise<{ id: string; login: string; status: string } | null> {
    if (!this.useRealHttp) return null;
    try {
      const res = await fetch(
        `https://${this.domain}/api/v1/users/${encodeURIComponent(email)}`,
        { headers: this.headers(), signal: AbortSignal.timeout(8000) }
      );
      if (!res.ok) throw new Error(`Okta findUser HTTP ${res.status}`);
      const u = await res.json() as { id: string; profile: { login: string }; status: string };
      return { id: u.id, login: u.profile.login, status: u.status };
    } catch (err) {
      logger.warn({ err }, '[OKTA] findUser failed');
      return null;
    }
  }

  /**
   * Reset a user's password via Okta lifecycle API.
   * Sends a password-reset email to the user directly.
   * Returns { success, resetLink? } — resetLink only on sandbox orgs.
   */
  public async resetPassword(email: string): Promise<{ success: boolean; method: string; detail: string }> {
    if (!this.useRealHttp) {
      logger.warn('[OKTA] No credentials — dry-run password reset');
      return { success: false, method: 'DRY_RUN', detail: 'OKTA_DOMAIN/OKTA_API_TOKEN not set' };
    }
    try {
      // Find the user first
      const user = await this.findUser(email);
      if (!user) {
        return { success: false, method: 'NOT_FOUND', detail: `No Okta user found for ${email}` };
      }

      // POST /api/v1/users/{id}/lifecycle/reset_password?sendEmail=true
      const res = await fetch(
        `https://${this.domain}/api/v1/users/${user.id}/lifecycle/reset_password?sendEmail=true`,
        { method: 'POST', headers: this.headers(), signal: AbortSignal.timeout(10000) }
      );
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Okta resetPassword HTTP ${res.status}: ${body}`);
      }
      logger.info(`[OKTA] Real HTTP: password reset email sent to ${email} (userId=${user.id})`);
      return {
        success: true,
        method: 'OKTA_EMAIL_RESET',
        detail: `Password reset email sent to ${email} via Okta (userId=${user.id})`,
      };
    } catch (err) {
      logger.warn({ err }, '[OKTA] resetPassword failed');
      return {
        success: false,
        method: 'ERROR',
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Unlock a locked-out Okta user.
   */
  public async unlockUser(email: string): Promise<{ success: boolean; detail: string }> {
    if (!this.useRealHttp) {
      return { success: false, detail: 'OKTA_DOMAIN/OKTA_API_TOKEN not set — dry-run' };
    }
    try {
      const user = await this.findUser(email);
      if (!user) return { success: false, detail: `No Okta user found for ${email}` };

      const res = await fetch(
        `https://${this.domain}/api/v1/users/${user.id}/lifecycle/unlock`,
        { method: 'POST', headers: this.headers(), signal: AbortSignal.timeout(10000) }
      );
      if (!res.ok) throw new Error(`Okta unlock HTTP ${res.status}`);
      logger.info(`[OKTA] Real HTTP: unlocked user ${email} (userId=${user.id})`);
      return { success: true, detail: `User ${email} unlocked in Okta (userId=${user.id})` };
    } catch (err) {
      logger.warn({ err }, '[OKTA] unlockUser failed');
      return { success: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}

export const oktaConnector = new OktaConnector();
