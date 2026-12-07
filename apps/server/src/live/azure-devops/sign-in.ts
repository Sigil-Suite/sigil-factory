// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { tokenClaims } from '../../ado/entra.js';
import { whoIsCalling } from '../../ado/identity.js';
import { AdoWorkItemGateway } from '../../ado/work-items.js';
import { Skip, type Check } from '../runner.js';
import { service, type AdoLiveContext } from './context.js';

/** Who the suite signs in as, and the stored service principal's own checks, which run whichever credential the suite uses. */

export const identity = ({ target, client, found }: AdoLiveContext): Check => ({
  id: 'identity',
  service,
  title:
    target.credential === 'service-principal'
      ? 'The stored service principal signs in, and Azure DevOps says it is the app, not a person'
      : 'The stored token signs in, and Azure DevOps says who it is: a person',
  run: async () => {
    const me = await whoIsCalling(client);
    found.me = me;
    if (!me) {
      throw new Error('Azure DevOps did not say who the credential belongs to');
    }
    if (target.credential === 'service-principal' && me.kind !== 'app') {
      throw new Error(`Azure DevOps says the service principal's token belongs to ${me.name}, read as ${me.kind === 'person' ? 'a person' : 'neither a person nor an app'}, not the app`);
    }
    if (target.credential === 'pat' && me.kind === 'app') {
      throw new Error(`Azure DevOps says the personal access token belongs to an app (${me.name}), not a person`);
    }
    return `as ${me.name} (${me.kind})`;
  },
});

export const appToken = ({ target }: AdoLiveContext): Check => ({
  id: 'app-token',
  service,
  title: 'The stored service principal gets a token from Microsoft Entra, issued to the app for Azure DevOps',
  run: async () => {
    const principal = target.servicePrincipal;
    if (!principal) {
      throw new Skip('no service principal is stored');
    }
    // The token itself is never printed: only what it says about whom it was issued to.
    const claims = tokenClaims(await principal.token());
    const appId = claims.appid ?? claims.azp;
    if (appId !== principal.clientId) {
      throw new Error(`the token was issued to the app "${String(appId)}", not the client ID that is stored`);
    }
    if (claims.idtyp !== undefined && claims.idtyp !== 'app') {
      throw new Error(`the token is for an identity of the type "${String(claims.idtyp)}", not an app`);
    }
    const until = typeof claims.exp === 'number' ? `, good until ${new Date(claims.exp * 1000).toISOString()}` : '';
    return `audience ${String(claims.aud)}${until}`;
  },
});

export const appIdentity = ({ target, found }: AdoLiveContext): Check => ({
  id: 'app-identity',
  service,
  title: "With the service principal's token, Azure DevOps says who the caller is: the app, not a person",
  needs: ['app-token'],
  run: async () => {
    const app = await whoIsCalling(target.servicePrincipal!.client);
    found.app = app;
    if (!app) {
      throw new Error('Azure DevOps did not say who the token belongs to');
    }
    if (app.kind !== 'app') {
      throw new Error(`Azure DevOps says the token belongs to ${app.name}, read as ${app.kind === 'person' ? 'a person' : 'neither a person nor an app'}`);
    }
    return `as ${app.name}`;
  },
});

export const appComment = ({ target, project, gateway, appMarker, found }: AdoLiveContext): Check => ({
  id: 'app-comment',
  service,
  title: 'A comment posted with the service principal is read back under the app\'s name',
  needs: ['app-identity', 'work-item'],
  run: async () => {
    const asApp = new AdoWorkItemGateway(target.servicePrincipal!.client);
    await asApp.addComment(project, found.itemId, `This comment was ${appMarker}.`);
    const comments = (await gateway.getContext(project, found.itemId)).comments;
    const posted = comments.find((comment) => comment.text.includes(appMarker));
    if (!posted) {
      throw new Error('the comment was posted, but is not among the comments read back');
    }
    if (posted.author !== found.app!.name) {
      throw new Error(`the comment posted as the app (${found.app!.name}) is under "${posted.author}"`);
    }
    return `by ${posted.author}`;
  },
});
