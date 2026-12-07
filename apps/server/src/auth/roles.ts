// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { USER_ROLES, type UserRole } from '@sigil-factory/shared';

/**
 * What each role may do is decided in the shared package (`packages/shared/src/roles.ts`),
 * so that the dashboard offers exactly the controls this server will accept. The server
 * gates every request with these; they are passed on here for the code that imports them.
 */
export { decodedPath, isPublicRead, requiredRole, requiredRoleForRequest, ROLE_REFUSALS, roleAllows } from '@sigil-factory/shared';

export const isUserRole = (value: unknown): value is UserRole => USER_ROLES.includes(value as UserRole);
