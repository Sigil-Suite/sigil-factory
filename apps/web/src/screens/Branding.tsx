// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import {
  brandName,
  checkLogo,
  DEFAULT_BRAND_NAME,
  LOGO_CONTENT_TYPES,
  LOGO_NAMES,
  LOGO_ROUTES,
  LOGO_THEMES,
  logoFor,
  MAX_BRAND_NAME_CHARS,
  MAX_LOGO_BYTES,
  MAX_SIGNATURE_CHARS,
  parseAccent,
  parseBrandName,
  parseSignature,
  SIGNATURE_LEAD,
  type LogoTheme,
  type SettingsView,
} from '@sigil-factory/shared';
import { useState, type CSSProperties, type FormEvent } from 'react';
import { useBranding } from '../branding.js';
import { accentContrastProblems, accentContrastText, accentsFor, accentVariables, DEFAULT_ACCENTS, PALETTE, THEMES, type Theme } from '../colours.js';
import { useResource } from '../resource.js';
import { BrandMark, ErrorNote, Titled, useAction, useDraft, useTypingHint, type Sender } from '../ui.js';

/** A logo chosen in this browser and not yet saved. */
interface ChosenLogo {
  /** The image as base64, as it is sent. */
  image: string;
  /** The same image as an address the preview can show without asking the server. */
  url: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // In pieces, because a whole image is too many arguments for one call.
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

const THEME_LABELS: Record<Theme, string> = { light: 'Light theme', dark: 'Dark theme' };

/** The file box of each logo: "Logo file", "Logo file for dark mode". */
const LOGO_FILE_LABELS: Record<LogoTheme, string> = { light: 'Logo file', dark: 'Logo file for dark mode' };

const NO_LOGOS: Record<LogoTheme, ChosenLogo | null> = { light: null, dark: null };

/**
 * The Branding card on the Settings screen: the deployment's own name, logo, logo for dark
 * mode and accent colour, and the signature under the factory's comments in Azure DevOps.
 * What is typed or chosen shows in the preview only; nothing changes for anyone until it is
 * saved. Removing a logo and resetting are the exceptions: each is a change of its own.
 *
 * It reads the settings, not the public branding, because the signature is given only to
 * someone who is signed in.
 */
export function Branding() {
  const { data: settings, error, setData } = useResource<SettingsView>('/api/settings', 0);
  const { setBranding } = useBranding();
  const data = settings?.branding;
  const storedName = data?.name ?? '';
  const storedAccent = data?.accent ?? '';
  const storedSignature = data?.signature ?? '';
  const [name, setName] = useDraft(storedName);
  const [accent, setAccent] = useDraft(storedAccent);
  const [signature, setSignature] = useDraft(storedSignature);
  // The hints of the boxes are for while they are typed into.
  const nameHint = useTypingHint(name !== storedName);
  const accentHint = useTypingHint(accent !== storedAccent);
  const signatureHint = useTypingHint(signature !== storedSignature);
  // The logos chosen in this browser and not yet saved, one for each theme.
  const [chosen, setChosen] = useState(NO_LOGOS);
  // Counts the times each file box was emptied: a new key gives a new, empty box.
  const [pickers, setPickers] = useState<Record<LogoTheme, number>>({ light: 0, dark: 0 });
  const [confirming, setConfirming] = useState(false);
  const action = useAction();
  const text = action.to('/api/settings/branding');
  const store: Record<LogoTheme, Sender> = { light: action.to(LOGO_ROUTES.light.store), dark: action.to(LOGO_ROUTES.dark.store) };
  const remove: Record<LogoTheme, Sender> = { light: action.to(LOGO_ROUTES.light.remove), dark: action.to(LOGO_ROUTES.dark.remove) };
  const reset = action.to('/api/settings/branding/reset');

  if (!data) {
    return error ? <ErrorNote error={error} /> : null;
  }

  const parsedName = parseBrandName(name);
  const parsedAccent = parseAccent(accent);
  const parsedSignature = parseSignature(signature);
  // What the preview shows: the draft where it can be read, otherwise what is saved.
  const draftName = parsedName.ok ? parsedName.value : data.name;
  const draftAccent = parsedAccent.ok ? parsedAccent.value : data.accent;
  const draftSignature = parsedSignature.ok ? parsedSignature.value : data.signature;
  const textChanged =
    (parsedName.ok ? (parsedName.value ?? '') : name) !== storedName ||
    (parsedAccent.ok ? (parsedAccent.value ?? '') : accent) !== storedAccent ||
    (parsedSignature.ok ? (parsedSignature.value ?? '') : signature) !== storedSignature;
  const stored: Record<LogoTheme, string | null> = { light: data.logo, dark: data.darkLogo };
  const anyChosen = LOGO_THEMES.some((theme) => chosen[theme] !== null);
  const nothingSet = data.name === null && data.accent === null && data.logo === null && data.darkLogo === null && data.signature === null;

  /** Every change answers with the settings as they now stand; the branding in them goes to the card and to the header. */
  const took = (view: SettingsView) => {
    setData(view);
    setBranding(view.branding);
  };
  const choose = (theme: LogoTheme, logo: ChosenLogo | null) => setChosen((current) => ({ ...current, [theme]: logo }));
  const emptyPicker = (theme: LogoTheme) => {
    choose(theme, null);
    setPickers((counts) => ({ ...counts, [theme]: counts[theme] + 1 }));
  };

  const pick = async (theme: LogoTheme, file: File | undefined) => {
    action.setError(null);
    if (!file) {
      choose(theme, null);
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    // The same check the server makes, on the file's own bytes, so a wrong file is caught before anything is sent.
    const checked = checkLogo(bytes, theme);
    if (!checked.ok) {
      emptyPicker(theme);
      action.setError(`${checked.error} Nothing was changed.`);
      return;
    }
    const base64 = toBase64(bytes);
    choose(theme, { image: base64, url: `data:${LOGO_CONTENT_TYPES[checked.value]};base64,${base64}` });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!parsedName.ok || !parsedAccent.ok || !parsedSignature.ok) {
      const refused = [parsedName, parsedAccent, parsedSignature].find((parsed) => !parsed.ok)!;
      action.setError(`${refused.ok ? '' : refused.error} Nothing was changed.`);
      return;
    }
    // The logos go first: they are what the server is likeliest to refuse, and then the name and the rest have not changed.
    for (const theme of LOGO_THEMES) {
      const logo = chosen[theme];
      if (!logo) {
        continue;
      }
      if (!(await store[theme].post({ image: logo.image }, took))) {
        return;
      }
      emptyPicker(theme);
    }
    if (textChanged) {
      await text.post({ name: parsedName.value, accent: parsedAccent.value, signature: parsedSignature.value }, took);
    }
  };

  const resetNow = () =>
    void reset.post(undefined, (view: SettingsView) => {
      took(view);
      LOGO_THEMES.forEach(emptyPicker);
      setConfirming(false);
    });

  /** Deletes the stored logo of a theme at once. A file chosen for it and not yet saved stays chosen. */
  const removeNow = (theme: LogoTheme) => void remove[theme].post(undefined, took);

  /** What the card says about each logo: what is in use now, and what the file may be. */
  const logoNotes: Record<LogoTheme, string> = {
    light: `${data.logo ? 'This factory has its own logo.' : 'The built-in logo is in use.'} A PNG, JPEG or WebP image of at most ${MAX_LOGO_BYTES / 1024} KB. It is shown small and square, and is the browser tab's icon too.`,
    dark: `${data.darkLogo ? 'This factory has its own logo for dark mode.' : 'There is no logo for dark mode, so the logo above is shown in both themes.'} Optional: shown in place of the logo wherever the dark theme is showing, and as the tab's icon in a browser that is set to dark. The same kinds of image and size.`,
  };

  const warnings = draftAccent === null ? [] : accentContrastProblems(draftAccent);

  return (
    <section className="card stack" aria-label="Branding">
      <Titled
        title="Branding"
        about="Make this factory look like your organization's: its own name, logo (and another for dark mode, if you like) and accent colour, shown in the header, on the sign-in page, in the browser tab and in chat notifications. The name is also what the factory calls itself in Azure DevOps: in its comments, its pull request descriptions and its commits. Light or dark stays each person's own choice."
      />
      <ErrorNote error={action.error} />
      <form onSubmit={(event) => void save(event)} className="stack">
        <label className="field">
          Factory name
          <input type="text" placeholder={DEFAULT_BRAND_NAME} value={name} onChange={(event) => setName(event.target.value)} className="full" {...nameHint.box} {...text.gate()} />
        </label>
        {nameHint.shown && (
          <span className="muted">
            Up to {MAX_BRAND_NAME_CHARS} characters. Leave it empty for {DEFAULT_BRAND_NAME}. Authenticator apps show it for accounts added from now on.
          </span>
        )}
        <div className="row end">
          <label className="field">
            Accent colour
            <input type="color" value={(draftAccent ?? DEFAULT_ACCENTS.light.accent).toLowerCase()} onChange={(event) => setAccent(event.target.value.toUpperCase())} style={{ minWidth: 0, width: 56, padding: 2 }} {...text.gate()} />
          </label>
          <label className="field grow">
            Accent colour as hex
            <input type="text" className="mono full" spellCheck={false} placeholder={DEFAULT_ACCENTS.light.accent} value={accent} onChange={(event) => setAccent(event.target.value)} {...accentHint.box} {...text.gate()} />
          </label>
        </div>
        {accentHint.shown && <span className="muted">One colour. The dark theme uses a lighter shade of it, and the soft backgrounds are worked out from it. Leave it empty for the built-in colour.</span>}
        {warnings.map((warning) => (
          <p key={warning.theme} role="status" className="warning">
            {accentContrastText(warning)} You can still save it.
          </p>
        ))}
        {LOGO_THEMES.map((theme) => (
          <div key={theme} className="stack gap-6">
            <div className="row end">
              <label className="field grow">
                {LOGO_FILE_LABELS[theme]}
                <input key={pickers[theme]} type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void pick(theme, event.target.files?.[0])} className="full" style={{ padding: 6 }} {...store[theme].gate()} />
              </label>
              <button type="button" className="btn" aria-label={`Remove the ${LOGO_NAMES[theme]}`} {...remove[theme].gate(stored[theme] === null)} onClick={() => removeNow(theme)}>
                Remove
              </button>
            </div>
            <span className="muted">{logoNotes[theme]}</span>
          </div>
        ))}
        <label className="field">
          Comment signature
          <input type="text" value={signature} onChange={(event) => setSignature(event.target.value)} className="full" {...signatureHint.box} {...text.gate()} />
        </label>
        {signatureHint.shown && (
          <span className="muted">
            One line of plain text, up to {MAX_SIGNATURE_CHARS} characters, added as the last line of every comment the factory posts on a work item or a pull request from now on. It is shown as typed: links and formatting in it do not work. Leave it empty for none.
          </span>
        )}
        <Preview name={draftName} logo={chosen.light?.url ?? data.logo} darkLogo={chosen.dark?.url ?? data.darkLogo} accent={draftAccent} signature={draftSignature} />
        <div className="row">
          <button type="submit" className="btn primary" aria-label="Save branding" {...text.gate(!textChanged && !anyChosen)}>
            Save
          </button>
          {!confirming && (
            <button type="button" className="btn danger" aria-label={`Reset branding to ${DEFAULT_BRAND_NAME}`} {...reset.gate(nothingSet)} onClick={() => setConfirming(true)}>
              Reset to {DEFAULT_BRAND_NAME}
            </button>
          )}
        </div>
      </form>
      {confirming && (
        <div role="group" aria-label="Reset branding" className="stack gap-8 separator">
          <p>Put the name, the logos and the colour back to the {DEFAULT_BRAND_NAME} defaults, and remove the comment signature? The stored logos are deleted. This cannot be undone.</p>
          <div className="row">
            <button type="button" className="btn danger" aria-label="Reset branding for good" {...reset.gate()} onClick={resetNow}>
              Reset
            </button>
            <button type="button" className="btn" aria-label="Cancel resetting branding" disabled={action.busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * The draft as it would look, once on a light surface and once on a dark one: the header's
 * logo and name, a primary button and something selected. Each sample shows the logo its
 * theme would: the dark one the logo for dark mode where there is one. The colours are
 * variables set on each sample alone, so nothing outside the preview changes. Under them is
 * a comment as the factory would post it in Azure DevOps, with the name in its footer and
 * the signature as its last line.
 */
function Preview({ name, logo, darkLogo, accent, signature }: { name: string | null; logo: string | null; darkLogo: string | null; accent: string | null; signature: string | null }) {
  const accents = accentsFor(accent);
  return (
    <div role="region" aria-label="Preview" className="stack gap-6">
      <h3>Preview</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
        {THEMES.map((theme) => {
          const colours = PALETTE[theme];
          const style = {
            '--surface': colours.surface,
            '--ink': colours.ink,
            '--muted': colours.muted,
            '--line': colours.line,
            '--tint': colours.tint,
            ...accentVariables(accents[theme]),
            background: 'var(--surface)',
            color: 'var(--ink)',
          } as CSSProperties;
          return (
            <div key={theme} role="group" aria-label={THEME_LABELS[theme]} className="sample gap-10" style={style}>
              <span className="brand">
                <BrandMark name={name} logo={logoFor({ logo, darkLogo }, theme)} />
              </span>
              <div className="row">
                <span className="btn primary static">
                  Primary button
                </span>
                <span className="btn on static">
                  Selected
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <div role="group" aria-label="Sample comment" className="sample">
        <span className="muted">A comment from the factory in Azure DevOps</span>
        <strong>Implementation plan</strong>
        <span>1. Add an Export button to the orders list.</span>
        <span>2. Cover the export with a test.</span>
        <hr className="rule" />
        <em>{brandName(name)}, plan stage. Prompt 1a2b3c4d5e6f, repo at 0a1b2c3d.</em>
        {signature !== null && <em>{`${SIGNATURE_LEAD}${signature}`}</em>}
      </div>
    </div>
  );
}
