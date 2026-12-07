// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The context each sealed value is bound to (see `seal` in crypto.ts). They are in one
 * place because rotating the master key has to open and re-seal with exactly the context
 * the value was first sealed with.
 */

/** A credential's value, sealed with its data key. */
export const credentialValueContext = (name: string) => `sigil-factory/credential/value/${name}`;
/** A credential's data key, sealed with the master key. */
export const credentialDataKeyContext = (name: string) => `sigil-factory/credential/data-key/${name}`;
/** A dashboard user's authenticator secret, sealed with the master key. */
export const totpSecretContext = (username: string) => `sigil-factory/user/totp/${username}`;
