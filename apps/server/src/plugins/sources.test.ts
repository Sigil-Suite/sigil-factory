// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { cloneRule, findPlugin, insidePath, isCommit, listedCommit, localHost, pluginRule, remoteGitConfig } from './sources.js';

const ORGANIZATION = 'https://dev.azure.com/contoso';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

describe('cloneRule', () => {
  it("clones a repo of the factory's own organization with its token, however the address spells the organization", () => {
    expect(cloneRule('https://dev.azure.com/contoso/Tools/_git/plugins', ORGANIZATION)).toEqual({ allowed: true, url: 'https://dev.azure.com/contoso/Tools/_git/plugins', credential: 'organization' });
    // The user name Azure DevOps puts in a clone address is taken out.
    expect(cloneRule('https://Contoso@dev.azure.com/Contoso/Tools/_git/plugins/', ORGANIZATION)).toEqual({ allowed: true, url: 'https://dev.azure.com/Contoso/Tools/_git/plugins', credential: 'organization' });
    expect(cloneRule('https://contoso.visualstudio.com/Tools/_git/plugins', ORGANIZATION)).toMatchObject({ allowed: true, credential: 'organization' });
    expect(cloneRule('https://dev.azure.com/contoso/Tools/_git/plugins', 'https://contoso.visualstudio.com/')).toMatchObject({ allowed: true, credential: 'organization' });
  });

  it('clones any other https address anonymously', () => {
    expect(cloneRule('https://github.com/contoso/tools.git', ORGANIZATION)).toEqual({ allowed: true, url: 'https://github.com/contoso/tools.git', credential: 'none' });
    expect(cloneRule('https://git.example.com/tools.git#readme', null)).toEqual({ allowed: true, url: 'https://git.example.com/tools.git', credential: 'none' });
  });

  it('refuses SSH and other protocols, an address with a credential in it, and another Azure DevOps organization', () => {
    expect(cloneRule('git@github.com:contoso/tools.git', ORGANIZATION)).toEqual({ allowed: false, reason: '"git@github.com:contoso/tools.git" is not an https address (SSH addresses are not fetched)' });
    expect(cloneRule('ssh://git@github.com/contoso/tools.git', ORGANIZATION)).toEqual({ allowed: false, reason: 'ssh addresses are not fetched, only https' });
    expect(cloneRule('http://git.example.com/tools.git', ORGANIZATION)).toEqual({ allowed: false, reason: 'http addresses are not fetched, only https' });
    expect(cloneRule('file:///srv/plugins', ORGANIZATION)).toEqual({ allowed: false, reason: 'file addresses are not fetched, only https' });
    expect(cloneRule('https://bot:hunter2@github.com/contoso/tools.git', ORGANIZATION)).toEqual({ allowed: false, reason: 'its address carries a credential, which the factory does not use' });
    expect(cloneRule('https://dev.azure.com/fabrikam/Tools/_git/plugins', ORGANIZATION)).toEqual({ allowed: false, reason: 'it is in an Azure DevOps organization other than the factory’s own' });
    expect(cloneRule('https://fabrikam.visualstudio.com/Tools/_git/plugins', ORGANIZATION)).toMatchObject({ allowed: false });
    // With no organization, or one the factory cannot read, no Azure DevOps repo is anyone's.
    expect(cloneRule('https://dev.azure.com/contoso/Tools/_git/plugins', null)).toMatchObject({ allowed: false });
    expect(cloneRule('https://dev.azure.com/contoso/Tools/_git/plugins', 'not an address')).toMatchObject({ allowed: false });
    expect(cloneRule('https://dev.azure.com/', ORGANIZATION)).toMatchObject({ allowed: false });
  });

  it('refuses a host that is an IP address or a name of a local network, saying which', () => {
    for (const address of ['https://127.0.0.1/x.git', 'https://10.0.0.5/x.git', 'https://2130706433/x.git', 'https://[::1]/x.git', 'https://localhost/x.git', 'https://git.localhost/x.git', 'https://gitserver/x.git', 'https://git.corp/x.git', 'https://nas.local/x.git', 'https://169.254.169.254/latest']) {
      expect(cloneRule(address, ORGANIZATION)).toMatchObject({ allowed: false, reason: expect.stringContaining('is an IP address or a name of a local network') });
    }
    expect(cloneRule('https://127.0.0.1/x.git', ORGANIZATION)).toEqual({ allowed: false, reason: 'its host 127.0.0.1 is an IP address or a name of a local network, not a public host' });
    expect(cloneRule('https://git.example.com/x.git', ORGANIZATION)).toMatchObject({ allowed: true, credential: 'none' });
  });
});

describe('localHost', () => {
  it('takes public names for public hosts, and every IP address, local name and private suffix for local ones', () => {
    expect(['github.com', 'dev.azure.com', 'gitlab.example.org', 'github.com.'].map(localHost)).toEqual([false, false, false, false]);
    expect(['8.8.8.8', '192.168.1.10', '[2001:db8::1]', 'fe80::1', 'LOCALHOST', 'intranet', 'git.internal', 'box.lan', 'printer.home.arpa', 'x.intranet', 'x.localdomain'].map(localHost)).toEqual(Array(11).fill(true));
  });
});

describe('pluginRule', () => {
  const inOrganization = cloneRule('https://dev.azure.com/contoso/Tools/_git/deploy', ORGANIZATION);
  const onGitHub = cloneRule('https://github.com/contoso/deploy.git', ORGANIZATION);

  it("lets a plugin's own repo in the organization be cloned with the factory's credential only when its marketplace is there too", () => {
    expect(pluginRule(inOrganization, 'organization')).toEqual(inOrganization);
    expect(pluginRule(inOrganization, 'none')).toEqual({ allowed: false, reason: "it is in the factory's Azure DevOps organization and its marketplace is not, and only a marketplace there may name a repo there" });
  });

  it('leaves an anonymous clone, or one refused already, as the address rule has it, wherever its marketplace is', () => {
    expect(pluginRule(onGitHub, 'none')).toEqual(onGitHub);
    expect(pluginRule(onGitHub, 'organization')).toEqual(onGitHub);
    const refused = cloneRule('git@github.com:contoso/deploy.git', ORGANIZATION);
    expect(pluginRule(refused, 'none')).toEqual(refused);
  });
});

describe('remoteGitConfig', () => {
  it('empties the credential helpers for every command that reaches a remote, and adds the header only when there is one', () => {
    expect(remoteGitConfig(null)).toEqual({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' });
    expect(remoteGitConfig('Authorization: Basic eDp5')).toEqual({
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'credential.helper',
      GIT_CONFIG_VALUE_0: '',
      GIT_CONFIG_KEY_1: 'http.extraHeader',
      GIT_CONFIG_VALUE_1: 'Authorization: Basic eDp5',
    });
  });
});

describe('listedCommit', () => {
  const listing = [`${A}\tHEAD`, `${A}\trefs/heads/main`, `${B}\trefs/heads/v2`, `${B}\trefs/tags/v1`, `${C}\trefs/tags/v1^{}`, `${A}\trefs/tags/v2`, 'garbage line', ''].join('\n');

  it("takes HEAD, a branch, a full ref name, or the commit an annotated tag points at, with the name to fetch it by", () => {
    expect(listedCommit(listing, null)).toEqual({ commit: A, name: 'HEAD' });
    expect(listedCommit(listing, 'main')).toEqual({ commit: A, name: 'refs/heads/main' });
    expect(listedCommit(listing, 'refs/tags/v2')).toEqual({ commit: A, name: 'refs/tags/v2' });
    expect(listedCommit(listing, 'v1')).toEqual({ commit: C, name: 'refs/tags/v1' });
    // A branch wins over a tag of the same name, as git takes it.
    expect(listedCommit(listing, 'v2')).toEqual({ commit: B, name: 'refs/heads/v2' });
    expect(listedCommit(`${A.toUpperCase()}\trefs/tags/plain\r\n`, 'plain')).toEqual({ commit: A, name: 'refs/tags/plain' });
  });

  it('is null for what the listing does not have', () => {
    expect(listedCommit(listing, 'release')).toBeNull();
    expect(listedCommit('', null)).toBeNull();
  });
});

describe('isCommit', () => {
  it('is true for a full commit only', () => {
    expect(isCommit(A)).toBe(true);
    expect(isCommit('main')).toBe(false);
    expect(isCommit('a'.repeat(12))).toBe(false);
    expect(isCommit(null)).toBe(false);
  });
});

describe('insidePath', () => {
  it('tidies a relative path, and refuses one that leaves or names nothing', () => {
    expect(insidePath('./plugins//lint/')).toBe('plugins/lint');
    expect(insidePath('plugins\\lint')).toBe('plugins/lint');
    expect(insidePath('../secrets')).toBeNull();
    expect(insidePath('plugins/../../x')).toBeNull();
    expect(insidePath('/etc')).toBeNull();
    expect(insidePath('C:/Windows')).toBeNull();
    expect(insidePath('./')).toBeNull();
  });
});

describe('findPlugin', () => {
  const marketplace = (plugins: unknown, metadata?: unknown) => JSON.stringify({ name: 'tools', owner: { name: 'Contoso' }, plugins, ...(metadata ? { metadata } : {}) });

  it('finds a plugin in a folder of the marketplace, from its root or under pluginRoot', () => {
    expect(findPlugin(marketplace([{ name: 'lint', source: './plugins/lint' }]), 'lint')).toEqual({ entry: { name: 'lint', strict: true, fields: { name: 'lint', source: './plugins/lint' } }, location: { inMarketplace: 'plugins/lint' } });
    expect(findPlugin(marketplace([{ name: 'lint', source: 'lint', strict: false }], { pluginRoot: './plugins/' }), 'lint')).toMatchObject({ entry: { strict: false }, location: { inMarketplace: 'plugins/lint' } });
  });

  it('finds a plugin kept in a repo of its own', () => {
    expect(findPlugin(marketplace([{ name: 'deploy', source: { source: 'github', repo: 'contoso/deploy', sha: A } }]), 'deploy')).toMatchObject({ location: { git: { url: 'https://github.com/contoso/deploy.git', ref: null, sha: A, path: null } } });
    expect(findPlugin(marketplace([{ name: 'deploy', source: { source: 'url', url: 'https://git.example.com/deploy.git', ref: 'stable' } }]), 'deploy')).toMatchObject({ location: { git: { url: 'https://git.example.com/deploy.git', ref: 'stable' } } });
    expect(findPlugin(marketplace([{ name: 'deploy', source: { source: 'git-subdir', url: 'https://git.example.com/mono.git', path: 'tools/deploy' } }]), 'deploy')).toMatchObject({ location: { git: { path: 'tools/deploy' } } });
  });

  it('says why the marketplace cannot be read', () => {
    expect(findPlugin(null, 'lint')).toEqual({ code: 'marketplace-unreadable', reason: 'the marketplace has no .claude-plugin/marketplace.json' });
    expect(findPlugin('{', 'lint')).toEqual({ code: 'marketplace-unreadable', reason: "the marketplace's .claude-plugin/marketplace.json is not valid JSON" });
    expect(findPlugin(JSON.stringify({ name: 'tools' }), 'lint')).toEqual({ code: 'marketplace-unreadable', reason: "the marketplace's .claude-plugin/marketplace.json lists no plugins" });
  });

  it('says when the marketplace has no plugin of the name', () => {
    expect(findPlugin(marketplace([{ name: 'format', source: './format' }, 'junk']), 'lint')).toEqual({ code: 'not-in-marketplace', reason: 'the marketplace lists no plugin named "lint"' });
  });

  it('refuses a source that is not a folder inside the marketplace or a git repo', () => {
    expect(findPlugin(marketplace([{ name: 'lint', source: '../elsewhere' }]), 'lint')).toEqual({ code: 'source-not-allowed', reason: 'its source "../elsewhere" is not a folder inside the marketplace' });
    expect(findPlugin(marketplace([{ name: 'lint', source: './../../etc' }]), 'lint')).toMatchObject({ code: 'source-not-allowed' });
    // A bare name is a folder only under pluginRoot, and a path with a slash only from `./`.
    expect(findPlugin(marketplace([{ name: 'lint', source: 'lint' }]), 'lint')).toMatchObject({ code: 'source-not-allowed' });
    expect(findPlugin(marketplace([{ name: 'lint', source: 'plugins/lint' }], { pluginRoot: './plugins' }), 'lint')).toMatchObject({ code: 'source-not-allowed' });
    expect(findPlugin(marketplace([{ name: 'lint', source: 'lint' }], { pluginRoot: 7 }), 'lint')).toMatchObject({ code: 'source-not-allowed' });
    expect(findPlugin(marketplace([{ name: 'lint' }]), 'lint')).toEqual({ code: 'source-not-allowed', reason: 'its entry in the marketplace has no source' });
    expect(findPlugin(marketplace([{ name: 'lint', source: { source: 'npm', package: '@contoso/lint' } }]), 'lint')).toEqual({
      code: 'source-not-allowed',
      reason: 'its source is of type "npm", which the factory does not fetch: only github, url and git-subdir sources are',
    });
  });
});
