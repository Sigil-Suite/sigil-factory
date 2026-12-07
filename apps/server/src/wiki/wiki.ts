// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Makes the GitHub wiki from the guides in `docs/`, which stay the only copy: a page for each
 * guide, named for readers, with its links turned into wiki links where the page they lead to
 * is in the wiki and into links to the repository where it is not; a home page and a sidebar
 * from the README's table of documentation; the screenshots in `docs/images`; and a footer
 * saying where the pages come from. `npm run wiki` writes it, and `npm run lint` fails when a
 * guide links to something that is not there or a screenshot is not shown anywhere.
 *
 * Nothing here reads a file: the script gives the files' text. See docs/publishing.md.
 */

export const IMAGE_FOLDER = 'docs/images';

/** Where the published repository is, for links to what the wiki does not hold. */
export const REPOSITORY_URL = 'https://github.com/Sigil-Suite/sigil-factory';
/** Where GitHub serves the wiki's own files, its pictures among them. */
export const WIKI_URL = `${REPOSITORY_URL}/wiki`;

export interface WikiPage {
  /** The guide, by its path from the repository's root. */
  source: string;
  /** The page's title in the wiki, which is also its file name with hyphens for spaces. */
  title: string;
}

/** The wiki's pages in the order its sidebar lists them, under these headings. */
export const WIKI_GROUPS: readonly { heading: string; pages: readonly WikiPage[] }[] = [
  {
    heading: 'Getting started',
    pages: [
      { source: 'docs/installing.md', title: 'Installing' },
      { source: 'docs/playbooks/linux.md', title: 'Linux and WSL2' },
      { source: 'docs/playbooks/macos.md', title: 'macOS' },
      { source: 'docs/playbooks/windows.md', title: 'Windows' },
      { source: 'docs/playbooks/setting-up.md', title: 'Setting up and troubleshooting' },
      { source: 'docs/playbooks/validating.md', title: 'Validating the factory' },
    ],
  },
  {
    heading: 'Using the factory',
    pages: [
      { source: 'docs/using-the-factory.md', title: 'Using the factory' },
      { source: 'docs/playbooks/plans.md', title: 'Plans as work items' },
      { source: 'docs/work-item-skill.md', title: 'The work item skill' },
      { source: 'docs/claude-plugin.md', title: 'The Claude Code plugin' },
      { source: 'docs/dashboard.md', title: 'The dashboard' },
      { source: 'docs/settings.md', title: 'Settings' },
      { source: 'docs/integrations.md', title: 'Notifications and webhooks' },
      { source: 'docs/admin-command.md', title: 'The admin command' },
    ],
  },
  {
    heading: 'Reference',
    pages: [
      { source: 'docs/api.md', title: 'Dashboard API' },
      { source: 'docs/live-checks.md', title: 'Live checks' },
    ],
  },
];

/**
 * The wiki's Sigil branding, drawn by `npm run docs:screenshots` (`e2e/screenshots/brand.shots.ts`):
 * the banner over the home page and the icon over the sidebar. GitHub allows a wiki no styles of
 * its own, so pictures are how it carries the brand. They are the wiki's only, not the guides'.
 */
export const WIKI_BANNER = 'docs/wiki/banner.png';
export const WIKI_ICON = 'docs/wiki/icon.png';

/** The screenshot the home page opens with, in `docs/images`. */
export const HOME_PICTURE = 'jobs.png';

/** The guides for people changing the factory, which stay in the repository: the wiki links to them there. */
export const DEVELOPER_GUIDES: readonly string[] = ['docs/testing.md', 'docs/internals.md', 'docs/publishing.md'];

const WIKI_PAGES = WIKI_GROUPS.flatMap((group) => group.pages);

/** A wiki page's file name, without `.md`: GitHub shows it as the title, with spaces for hyphens. */
export const pageName = (title: string) => title.replace(/[\\/:*?"<>|#%]/g, '').trim().replace(/\s+/g, '-');

/**
 * The anchor GitHub gives a heading: lower case, without punctuation but hyphens and
 * underscores, spaces made hyphens, and `-1`, `-2` on a repeat. `seen` counts the anchors so far.
 */
export function headingAnchor(text: string, seen: Map<string, number>): string {
  const plain = text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g, '$1');
  const base = plain
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/ /g, '-');
  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

/** The path a relative link from `from` leads to, from the repository's root, or null when it climbs out of it. */
export function resolvePath(from: string, target: string): string | null {
  const parts = from.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') {
      if (parts.length === 0) {
        return null;
      }
      parts.pop();
    } else if (part !== '.' && part !== '') {
      parts.push(part);
    }
  }
  return parts.join('/');
}

/** Each line of a guide, and whether it is inside a fenced code block, where nothing is a link. */
function proseLines(text: string): { line: string; code: boolean }[] {
  let fence: string | null = null;
  return text.split('\n').map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (fence === null || (marker[0] === fence[0] && marker.length >= fence.length))) {
      const opening = fence === null;
      fence = opening ? marker : null;
      return { line, code: true };
    }
    return { line, code: fence !== null };
  });
}

/** Calls `change` on the target of each inline link and image outside code, and puts back what it returns. */
export function mapLinks(text: string, change: (target: string) => string): string {
  return proseLines(text)
    .map(({ line, code }) =>
      code
        ? line
        : line
            .split(/(`+[^`]*`+)/)
            .map((piece, index) => (index % 2 === 1 ? piece : piece.replace(/(\]\()([^()\s]+)(\))/g, (_, open: string, target: string, close: string) => `${open}${change(target)}${close}`)))
            .join(''),
    )
    .join('\n');
}

/** The file name a screenshot's picture in the dark theme has, beside the light one's: `jobs.png` and `jobs-dark.png`. */
export const darkTwin = (image: string) => image.replace(/\.png$/, '-dark.png');

/**
 * Turns each picture of a wiki page that has a dark twin into the two, so that GitHub shows
 * the one of the reader's theme. A guide links only the light one, which is what it shows in
 * the repository. The dark one's address is absolute: GitHub makes an `<img>`'s `src` an address
 * in the wiki, but leaves a `<source>`'s `srcset` as written, where a relative one is not found.
 */
export function withDarkTwins(text: string, hasTwin: (image: string) => boolean): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return proseLines(text)
    .map(({ line, code }) =>
      code
        ? line
        : line.replace(/!\[([^\]]*)\]\((images\/[^()\s]+\.png)\)/g, (whole, alt: string, image: string) =>
            hasTwin(image) ? `<picture><source media="(prefers-color-scheme: dark)" srcset="${WIKI_URL}/${darkTwin(image)}"><img alt="${escape(alt)}" src="${image}"></picture>` : whole,
          ),
    )
    .join('\n');
}

/** The second-level headings of a guide outside code, with their anchors. */
export function sections(text: string): { title: string; anchor: string }[] {
  const seen = new Map<string, number>();
  const found: { title: string; anchor: string }[] = [];
  for (const { line, code } of proseLines(text)) {
    const heading = code ? null : /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
    if (heading) {
      const anchor = headingAnchor(heading[2]!, seen);
      if (heading[1] === '##') {
        found.push({ title: heading[2]!.replace(/`/g, ''), anchor });
      }
    }
  }
  return found;
}

/** The README's table of documentation: each guide's path and what it says is in it. */
export function documentationTable(readme: string): Map<string, string> {
  const rows = new Map<string, string>();
  for (const match of readme.matchAll(/^\| \[[^\]]+\]\(([^)]+\.md)\) \| (.+) \|$/gm)) {
    rows.set(match[1]!, match[2]!.trim());
  }
  return rows;
}

export interface WikiInput {
  /** Every guide in `docs/` and the README, by path from the root, with `\n` line ends. */
  guides: Readonly<Record<string, string>>;
  /** Every file in the repository, by path from the root: what a link may lead to. */
  files: ReadonlySet<string>;
  /** The commit the wiki is made from, named in its footer. */
  commit: string;
}

export interface Wiki {
  /** The wiki's Markdown files by name: a page for each guide, `Home.md`, `_Sidebar.md` and `_Footer.md`. */
  pages: Record<string, string>;
  /** The screenshots the pages show, by path from the root; each goes to `images/` in the wiki. */
  images: string[];
  /** What is wrong, in words for whoever ran it: links that lead nowhere, screenshots not shown, guides left out. */
  problems: string[];
}

/** The wiki made from the guides, and what stops it being made. */
export function buildWiki({ guides, files, commit }: WikiInput): Wiki {
  const problems: string[] = [];
  const pages: Record<string, string> = {};
  const images = new Set<string>();
  const wikiPage = new Map(WIKI_PAGES.map((page) => [page.source, pageName(page.title)]));
  const isFolder = (path: string) => [...files].some((file) => file.startsWith(`${path}/`));

  // Every guide is either a wiki page or a developer's guide, so a new one is placed on purpose.
  const table = documentationTable(guides['README.md'] ?? '');
  for (const listed of table.keys()) {
    if (!wikiPage.has(listed) && !DEVELOPER_GUIDES.includes(listed)) {
      problems.push(`README.md lists ${listed}, which is neither a page of the wiki nor a developer's guide: add it to WIKI_GROUPS or DEVELOPER_GUIDES in apps/server/src/wiki/wiki.ts.`);
    }
  }

  // Each guide's links, checked and pointed where the wiki's reader can follow them.
  const linkFrom = (source: string, inWiki: boolean) => (target: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) {
      return target;
    }
    const [path = '', anchor] = target.split('#', 2);
    const resolved = resolvePath(source, decodeURI(path));
    const exists = resolved !== null && (files.has(resolved) || isFolder(resolved));
    if (!exists) {
      problems.push(`${source} links to ${target}, which is not in the repository.`);
      return target;
    }
    const hash = anchor === undefined ? '' : `#${anchor}`;
    if (resolved.startsWith(`${IMAGE_FOLDER}/`)) {
      images.add(resolved);
      return inWiki ? `images/${resolved.slice(IMAGE_FOLDER.length + 1)}` : target;
    }
    const page = wikiPage.get(resolved);
    if (page !== undefined) {
      return `${page}${hash}`;
    }
    return `${REPOSITORY_URL}/${isFolder(resolved) ? 'tree' : 'blob'}/main/${resolved}${hash}`;
  };

  for (const [source, text] of Object.entries(guides)) {
    if (wikiPage.has(source)) {
      continue;
    }
    // The guides left in the repository are checked too, so a screenshot they show counts as shown.
    mapLinks(text, linkFrom(source, false));
  }

  // A picture with a dark twin is shown in the reader's theme, and the twin goes into the wiki with it.
  const twinned = (text: string) =>
    withDarkTwins(text, (image) => {
      const twin = `${IMAGE_FOLDER}/${darkTwin(image.slice('images/'.length))}`;
      if (files.has(twin)) {
        images.add(twin);
      }
      return files.has(twin);
    });

  for (const page of WIKI_PAGES) {
    const text = guides[page.source];
    if (text === undefined) {
      problems.push(`${page.source} is missing: the wiki's page "${page.title}" is made from it.`);
      continue;
    }
    // The wiki shows the page's name as its title, so the guide's own first heading goes.
    const linked = mapLinks(text.replace(/^# .*\n+/, ''), linkFrom(page.source, true)).trimEnd();
    const body = twinned(linked);
    const contents = sections(body);
    const list = contents.length > 2 ? `**On this page:** ${contents.map((section) => `[${section.title}](#${section.anchor})`).join(' · ')}\n\n` : '';
    pages[`${pageName(page.title)}.md`] = `${list}${body}\n`;
  }

  // The home page shows the dashboard's first screen, when there is a picture of it.
  const front = `${IMAGE_FOLDER}/${HOME_PICTURE}`;
  if (files.has(front)) {
    images.add(front);
  }
  const homePicture = files.has(front) ? [twinned(`![The dashboard's Jobs screen: today's counts and spend, and each job with its work item, stage and status](images/${HOME_PICTURE})`), ''] : [];
  const branding = (file: string) => {
    if (!files.has(file)) {
      return null;
    }
    images.add(file);
    return `images/${file.slice(file.lastIndexOf('/') + 1)}`;
  };
  const banner = branding(WIKI_BANNER);
  const icon = branding(WIKI_ICON);

  pages['Home.md'] = [
    ...(banner ? [`![Sigil Factory: tag a work item, get a pull request](${banner})`, ''] : []),
    'Sigil Factory is a software factory for Azure DevOps. A service watches work items for `factory:*` tags, runs a Claude agent for each stage of the work, writes the results back as comments, branches and pull requests, and has a dashboard for jobs, costs, transcripts and settings.',
    '',
    ...homePicture,
    `New here? Start with [Installing](${pageName('Installing')}), then [Setting up and troubleshooting](${pageName('Setting up and troubleshooting')}).`,
    '',
    ...WIKI_GROUPS.flatMap((group) => [
      `## ${group.heading}`,
      '',
      ...group.pages.map((page) => {
        const about = table.get(page.source);
        return `- [${page.title}](${pageName(page.title)})${about ? `: ${about}` : ''}`;
      }),
      '',
    ]),
    '## Changing the factory',
    '',
    `The guides for developers are in the repository: ${DEVELOPER_GUIDES.map((guide) => `[${guide.slice('docs/'.length)}](${REPOSITORY_URL}/blob/main/${guide})`).join(', ')}, and [CONTRIBUTING.md](${REPOSITORY_URL}/blob/main/CONTRIBUTING.md).`,
    '',
  ].join('\n');

  pages['_Sidebar.md'] = [
    ...(icon ? [`<p align="center"><a href="Home"><img src="${icon}" alt="Sigil Factory" width="72"></a></p>`, ''] : []),
    `**[Home](Home)**`,
    '',
    ...WIKI_GROUPS.flatMap((group) => [`**${group.heading}**`, '', ...group.pages.map((page) => `- [${page.title}](${pageName(page.title)})`), '']),
    `**[Source code](${REPOSITORY_URL})**`,
    '',
  ].join('\n');

  pages['_Footer.md'] = `This wiki is made from the \`docs\` folder of [Sigil Factory](${REPOSITORY_URL}) at ${commit.slice(0, 7)}, and is made again each time the repository is published. To report a mistake in it, [open an issue](${REPOSITORY_URL}/issues).\n`;

  // A screenshot no guide shows is one a guide stopped showing, or one taken for nothing. A dark
  // twin is shown with its light one, in the repository's guides as much as in the wiki.
  for (const file of [...files].filter((file) => file.startsWith(`${IMAGE_FOLDER}/`)).sort()) {
    if (!images.has(file) && !(file.endsWith('-dark.png') && images.has(file.replace(/-dark\.png$/, '.png')))) {
      problems.push(`${file} is not shown by any guide. Show it, or remove it and its picture in e2e/screenshots.`);
    }
  }
  return { pages, images: [...images].sort(), problems };
}
