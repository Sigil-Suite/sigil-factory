// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { brandName, USER_ROLES, type UserRole, type UserView } from '@sigil-factory/shared';
import { createHash, randomBytes } from 'node:crypto';
import { asc, eq, lt } from 'drizzle-orm';
import { totpSecretContext as totpContext } from '../credentials/contexts.js';
import { open, seal } from '../credentials/crypto.js';
import type { Db } from '../db/client.js';
import { sessions, users } from '../db/schema.js';
import { SettingsRepository } from '../db/settings.js';
import { hashPassword, PASSWORD_COST, unmatchableHash, verifyPassword, type PasswordCost } from './passwords.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp.js';

export const SESSION_LIFETIME_MS = 12 * 60 * 60_000;
/** After this many wrong sign-ins in a row the account is locked for a while. */
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MS = 15 * 60_000;
/** How long a password given again counts for sensitive changes. */
export const CONFIRMATION_MS = 5 * 60_000;

export class AccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountError';
  }
}

export interface NewAccount {
  username: string;
  /** Shown once, when the account is created, to set up the authenticator app. */
  totpSecret: string;
  otpauthUrl: string;
}

const normalise = (username: string) => username.trim().toLowerCase();
/** An unknown value in the database is treated as the least a role can be. */
const asRole = (value: string): UserRole => ((USER_ROLES as readonly string[]).includes(value) ? (value as UserRole) : 'viewer');
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Dashboard accounts and sessions. A sign-in needs the password and a current code from
 * the user's authenticator app. Passwords are stored as scrypt hashes, authenticator
 * secrets are sealed with the master key, and only a hash of each session token is kept.
 */
export class Accounts {
  constructor(
    private readonly db: Db,
    private readonly masterKey: Buffer,
    private readonly now: () => number = Date.now,
    /** What a password is hashed at. Always the default in the factory; a test passes a lower one, so that its sign-ins are quick. */
    private readonly passwordCost: PasswordCost = PASSWORD_COST,
  ) {}

  async create(username: string, password: string, role: UserRole = 'admin'): Promise<NewAccount> {
    const name = normalise(username);
    if (!/^[a-z0-9][a-z0-9._@-]{1,63}$/.test(name)) {
      throw new AccountError('A username is 2 to 64 letters, digits, dots, dashes, underscores or @ signs');
    }
    const [existing] = await this.db.select({ username: users.username }).from(users).where(eq(users.username, name));
    if (existing) {
      throw new AccountError(`The user "${name}" already exists`);
    }
    const totpSecret = generateTotpSecret();
    const timestamp = this.now();
    await this.db.insert(users).values({
      username: name,
      passwordHash: await hashPassword(password, this.passwordCost),
      role,
      sealedTotpSecret: seal(this.masterKey, Buffer.from(totpSecret, 'utf8'), totpContext(name)),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    // The issuer is what an authenticator app lists the account under: the deployment's own name when it has one.
    // An account enrolled earlier keeps the name it was enrolled with.
    const issuer = brandName(await new SettingsRepository(this.db).getBrandName());
    return { username: name, totpSecret, otpauthUrl: otpauthUrl(name, totpSecret, issuer) };
  }

  /** Every account with its role, for the Users screen. Never a password hash or a secret. */
  async listUsers(): Promise<UserView[]> {
    const now = this.now();
    const rows = await this.db.select().from(users).orderBy(asc(users.username));
    return rows.map((row) => ({ username: row.username, role: asRole(row.role), createdAt: row.createdAt, locked: row.lockedUntil !== null && row.lockedUntil > now }));
  }

  /** The role of an account, or null when there is no such account. */
  async roleOf(username: string): Promise<UserRole | null> {
    const [row] = await this.db.select({ role: users.role }).from(users).where(eq(users.username, normalise(username)));
    return row ? asRole(row.role) : null;
  }

  /** Changes what an account may do. The last administrator cannot be demoted. */
  async setRole(username: string, role: UserRole): Promise<void> {
    const name = normalise(username);
    const current = await this.roleOf(name);
    if (current === null) {
      throw new AccountError(`There is no user "${name}"`);
    }
    if (current === 'admin' && role !== 'admin' && (await this.countAdmins()) <= 1) {
      throw new AccountError('This is the only administrator. Make someone else an administrator first');
    }
    await this.db.update(users).set({ role, updatedAt: this.now() }).where(eq(users.username, name));
  }

  /** Removes an account and signs it out everywhere. The last administrator cannot be removed. */
  async removeUser(username: string): Promise<void> {
    const name = normalise(username);
    const current = await this.roleOf(name);
    if (current === null) {
      throw new AccountError(`There is no user "${name}"`);
    }
    if (current === 'admin' && (await this.countAdmins()) <= 1) {
      throw new AccountError('This is the only administrator, so it cannot be removed');
    }
    await this.remove(name);
  }

  private async countAdmins(): Promise<number> {
    const rows = await this.db.select({ username: users.username }).from(users).where(eq(users.role, 'admin'));
    return rows.length;
  }

  async list(): Promise<string[]> {
    const rows = await this.db.select({ username: users.username }).from(users).orderBy(asc(users.username));
    return rows.map((row) => row.username);
  }

  /** Removes a user and signs them out everywhere. Returns false if there was no such user. */
  async remove(username: string): Promise<boolean> {
    const removed = await this.db.delete(users).where(eq(users.username, normalise(username))).returning({ username: users.username });
    return removed.length > 0;
  }

  /** Sets a new password, signs the user out everywhere and clears any lockout. */
  async setPassword(username: string, password: string): Promise<void> {
    const name = normalise(username);
    const updated = await this.db
      .update(users)
      .set({ passwordHash: await hashPassword(password, this.passwordCost), failedAttempts: 0, lockedUntil: null, updatedAt: this.now() })
      .where(eq(users.username, name))
      .returning({ username: users.username });
    if (updated.length === 0) {
      throw new AccountError(`There is no user "${name}"`);
    }
    await this.db.delete(sessions).where(eq(sessions.username, name));
  }

  /**
   * Checks a sign-in and, if it is right, starts a session and returns its token. Returns
   * null for any failure, without saying which part was wrong.
   */
  async signIn(username: string, password: string, code: string): Promise<{ token: string; username: string; expiresAt: number } | null> {
    const name = normalise(username);
    const now = this.now();
    const [user] = await this.db.select().from(users).where(eq(users.username, name));
    if (!user) {
      // Spend the same effort as for a real user, so timing does not reveal who exists.
      await verifyPassword(password, unmatchableHash(this.passwordCost));
      return null;
    }
    if (user.lockedUntil !== null && user.lockedUntil > now) {
      return null;
    }

    const passwordOk = await verifyPassword(password, user.passwordHash);
    const secret = open(this.masterKey, user.sealedTotpSecret, totpContext(name)).toString('utf8');
    const step = passwordOk ? verifyTotp(secret, code, now, user.lastTotpStep) : null;
    if (step === null) {
      const failedAttempts = user.failedAttempts + 1;
      const locked = failedAttempts >= MAX_FAILED_ATTEMPTS;
      await this.db
        .update(users)
        .set({ failedAttempts: locked ? 0 : failedAttempts, lockedUntil: locked ? now + LOCKOUT_MS : user.lockedUntil })
        .where(eq(users.username, name));
      return null;
    }

    await this.db.update(users).set({ failedAttempts: 0, lockedUntil: null, lastTotpStep: step }).where(eq(users.username, name));
    await this.db.delete(sessions).where(lt(sessions.expiresAt, now));
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + SESSION_LIFETIME_MS;
    await this.db.insert(sessions).values({ tokenHash: hashToken(token), username: name, createdAt: now, expiresAt });
    return { token, username: name, expiresAt };
  }

  /**
   * Checks the password of a signed-in user again, before a sensitive change. Wrong
   * guesses count towards the same lockout as sign-in.
   */
  async confirmPassword(username: string, password: string): Promise<boolean> {
    const name = normalise(username);
    const now = this.now();
    const [user] = await this.db.select().from(users).where(eq(users.username, name));
    if (!user || (user.lockedUntil !== null && user.lockedUntil > now)) {
      return false;
    }
    if (await verifyPassword(password, user.passwordHash)) {
      await this.db.update(users).set({ failedAttempts: 0, lockedUntil: null }).where(eq(users.username, name));
      return true;
    }
    const failedAttempts = user.failedAttempts + 1;
    const locked = failedAttempts >= MAX_FAILED_ATTEMPTS;
    await this.db
      .update(users)
      .set({ failedAttempts: locked ? 0 : failedAttempts, lockedUntil: locked ? now + LOCKOUT_MS : user.lockedUntil })
      .where(eq(users.username, name));
    return false;
  }

  /**
   * Marks a session as confirmed when its user gives the right password again. For the
   * next few minutes that session may make sensitive changes without being asked again.
   */
  async confirmSession(token: string | undefined, password: string): Promise<boolean> {
    const username = await this.sessionUser(token);
    if (!token || !username || !(await this.confirmPassword(username, password))) {
      return false;
    }
    await this.db.update(sessions).set({ confirmedAt: this.now() }).where(eq(sessions.tokenHash, hashToken(token)));
    return true;
  }

  /** True when the session's user gave their password again within the last few minutes. */
  async recentlyConfirmed(token: string | undefined): Promise<boolean> {
    if (!token) {
      return false;
    }
    const now = this.now();
    const [session] = await this.db.select().from(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    return Boolean(session && session.expiresAt > now && session.confirmedAt !== null && session.confirmedAt > now - CONFIRMATION_MS);
  }

  /** The user a session token belongs to, with their role; null if it is unknown or has expired. */
  async sessionAccount(token: string | undefined): Promise<{ username: string; role: UserRole } | null> {
    const username = await this.sessionUser(token);
    const role = username ? await this.roleOf(username) : null;
    return username && role ? { username, role } : null;
  }

  /** The user a session token belongs to, or null if it is unknown or has expired. */
  async sessionUser(token: string | undefined): Promise<string | null> {
    if (!token) {
      return null;
    }
    const [session] = await this.db.select().from(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    return session && session.expiresAt > this.now() ? session.username : null;
  }

  async signOut(token: string | undefined): Promise<void> {
    if (token) {
      await this.db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    }
  }
}
