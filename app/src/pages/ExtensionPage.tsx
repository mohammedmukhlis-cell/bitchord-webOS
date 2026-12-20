import { ChevronRight } from 'lucide-react';
import { useState, type ComponentType } from 'react';
import { FaChrome, FaFirefoxBrowser } from 'react-icons/fa';
import { SiDiscord, SiSpotify, SiYoutubemusic } from 'react-icons/si';
import type { Capability } from '@bitchord/shared/bridge';
import { PageHeader } from '@/components/PageHeader';
import { config } from '@/config';
import { useExtension, type ExtensionStatus } from '@/extension/useExtension';
import { downloadUrl, useExtensionUpdate, usePublishedExtension, type PublishedExtension } from '@/extension/useExtensionUpdate';
import { useRefreshYtAuth, useSetConnected, useYtAuth, type YtAuthStatus } from '@/extension/useYtAuth';
import { PrefetchLink } from '@/components/PrefetchLink';
import { getWebOSProxyToken, getWebOSProxyUrl } from '@/utils/webosProxy';
import { DiscordIntegration, SpotifyIntegration } from './IntegrationSettings';
import { settingsUi } from './settingsStyles';

type Browser = 'chrome' | 'firefox';

interface Download {
  browser: Browser;
  title: string;
  detail: string;
  href: string;
  Icon: ComponentType<{ size?: number; className?: string }>;
  steps: string[];
  updateSteps: string[];
}

/**
 * The two builds, as published (extension.json): the zip and the folder in it
 * carry the version, "bitchord-extension-chrome (0.4.3)". Before that file
 * has loaded, the configured URLs and the unversioned names stand in.
 */
function downloadsFor(published: PublishedExtension | null): Download[] {
  const folder = (browser: Browser) => `bitchord-extension-${browser}${published ? ` (${published.version})` : ''}`;
  return [
    {
      browser: 'chrome',
      title: 'Download for Chrome',
      detail: 'Chrome, Edge, Brave and other Chromium browsers',
      href: published ? downloadUrl(published.files.chrome) : config.extensionChromeUrl,
      Icon: FaChrome,
      steps: [
        `Extract the zip somewhere you’ll keep it. It holds one folder, ${folder('chrome')}.`,
        'Open chrome://extensions and turn on Developer mode.',
        'Choose Load unpacked and select that folder.',
        'Come back to this page: the status above turns to Installed.',
      ],
      updateSteps: [
        `Extract the new zip. It holds ${folder('chrome')}.`,
        'In chrome://extensions, choose Load unpacked and select that folder. It has the same ID, so it takes the old one’s place and keeps your settings.',
        'Delete the old folder, then come back to this page: the version above updates on its own.',
      ],
    },
    {
      browser: 'firefox',
      title: 'Download for Firefox',
      detail: 'Firefox 128 or newer',
      href: published ? downloadUrl(published.files.firefox) : config.extensionFirefoxUrl,
      Icon: FaFirefoxBrowser,
      steps: [
        `Extract the zip. It holds one folder, ${folder('firefox')}.`,
        'Open about:debugging#/runtime/this-firefox and choose Load Temporary Add-on.',
        'Select manifest.json inside that folder.',
        'Firefox removes temporary add-ons when it quits; a signed version is coming.',
      ],
      updateSteps: [
        `Extract the new zip. It holds ${folder('firefox')}.`,
        'In about:debugging, choose Load Temporary Add-on and select manifest.json in the new folder.',
        'Come back to this page: the version above updates on its own.',
      ],
    },
  ];
}

/** The browser this page is open in, to put its download first. */
const currentBrowser: Browser = /firefox/i.test(navigator.userAgent) ? 'firefox' : 'chrome';

interface Integration {
  name: string;
  Icon: ComponentType<{ size?: number; className?: string }>;
  color: string;
  capability: Capability;
  /** What the row says when the extension serves this integration. */
  ready: string;
}

const INTEGRATIONS: Integration[] = [
  { name: 'YouTube Music', Icon: SiYoutubemusic, color: '#ff0033', capability: 'yt', ready: 'Playback ready · not signed in' },
  { name: 'Spotify', Icon: SiSpotify, color: '#1ed760', capability: 'spotify', ready: 'Not connected' },
  { name: 'Discord', Icon: SiDiscord, color: '#5865f2', capability: 'discord', ready: 'Off' },
];

/** YouTube Music's row: who requests act as, once the extension reports it. */
function youtubeStatus(auth: YtAuthStatus): string | null {
  if (auth.state !== 'ready') return null;
  const { browserSignedIn, connected, active } = auth.auth;
  if (!browserSignedIn) return 'Playback ready · not signed in';
  if (!connected) return 'Disconnected';
  return active ? `Signed in as ${active.name}` : 'Signed in · no account could be read';
}

/** One integration's state, honest about what this extension version can do. */
function integrationStatus(status: ExtensionStatus, integration: Integration, auth: YtAuthStatus): string {
  if (status.state === 'checking') return 'Checking…';
  if (status.state === 'missing') return 'Needs the extension';
  if (!status.extension.info.capabilities.includes(integration.capability)) return 'Not available in this version yet';
  return (integration.capability === 'yt' && youtubeStatus(auth)) || integration.ready;
}

export default function ExtensionPage() {
  const status = useExtension();
  const update = useExtensionUpdate();
  const DOWNLOADS = downloadsFor(usePublishedExtension());
  const auth = useYtAuth();
  const refreshAuth = useRefreshYtAuth();
  const setConnected = useSetConnected();
  const [chosen, setChosen] = useState<Browser | null>(null);
  const [updating, setUpdating] = useState(false);
  const [cookieInput, setCookieInput] = useState('');
  const [cookieBusy, setCookieBusy] = useState(false);
  const [cookieNotice, setCookieNotice] = useState<string | null>(null);
  const [cookieError, setCookieError] = useState<string | null>(null);
  const downloads = [...DOWNLOADS].sort((a, b) => Number(b.browser === currentBrowser) - Number(a.browser === currentBrowser));
  const installedBrowser: Browser | null =
    status.state === 'present' ? (status.extension.info.browser === 'firefox' ? 'firefox' : 'chrome') : null;
  const forUpdate = DOWNLOADS.find((d) => d.browser === (installedBrowser ?? currentBrowser))!;
  const steps = DOWNLOADS.find((d) => d.browser === chosen)?.steps;

  if (config.webOS) {
    const proxyUrl = getWebOSProxyUrl().replace(/\/+$/, '');
    const proxyToken = getWebOSProxyToken();
    const authPageUrl = proxyUrl
      ? `${proxyUrl}/auth${proxyToken ? `?token=${encodeURIComponent(proxyToken)}` : ''}`
      : '';
    const ytState = auth.state === 'ready' ? auth.auth : null;

    const callProxyAuth = async (method: 'POST' | 'DELETE', cookie?: string) => {
      if (!proxyUrl) {
        setCookieError('Configure your companion proxy in Settings first.');
        return;
      }
      setCookieBusy(true);
      setCookieNotice(null);
      setCookieError(null);
      try {
        const target = new URL(`${proxyUrl}/auth`);
        if (proxyToken) target.searchParams.set('token', proxyToken);
        const res = await fetch(target.toString(), {
          method,
          headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
          body: method === 'POST' ? JSON.stringify({ cookie: cookie ?? '' }) : undefined,
        });
        const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
        if (method === 'POST') setCookieInput('');
        await refreshAuth.mutateAsync();
        setCookieNotice(method === 'POST' ? 'Saved YouTube Music session on companion proxy.' : 'Signed out on companion proxy.');
      } catch (err) {
        setCookieError(err instanceof Error ? err.message : String(err));
      } finally {
        setCookieBusy(false);
      }
    };

    return (
      <div className={settingsUi.centered}>
        <PageHeader title="YouTube Music Sign-In" back fallback="/settings" />
        <div className={settingsUi.body}>
          <section className={settingsUi.group} aria-live="polite">
            <div className={settingsUi.row}>
              <span>Companion proxy</span>
              <span className={settingsUi.value}>
                {status.state === 'checking' && 'Checking…'}
                {status.state === 'missing' && (proxyUrl ? 'Unreachable' : 'Not configured')}
                {status.state === 'present' && (
                  <>
                    <span className={settingsUi.dot} aria-hidden="true" />
                    Connected
                  </>
                )}
              </span>
            </div>
            <div className={settingsUi.row}>
              <span>YouTube Music</span>
              <span className={settingsUi.value}>
                {youtubeStatus(auth) ?? (status.state === 'checking' ? 'Checking…' : 'Not connected')}
              </span>
            </div>
            {ytState?.active && (
              <div className={settingsUi.row}>
                <span>Channel</span>
                <span className={settingsUi.value}>
                  {ytState.active.name}
                  {ytState.active.handle ? ` (${ytState.active.handle})` : ''}
                </span>
              </div>
            )}
          </section>

          {authPageUrl ? (
            <>
              <h2 className={settingsUi.sectionHeader}>Sign in from your phone or PC</h2>
              <section className={settingsUi.group}>
                <div className="px-4 py-3.5 type-body text-secondary">
                  <div className="text-primary font-medium">Open this address on your phone or PC on the same Wi-Fi:</div>
                  <div className="mt-2 select-all rounded-[10px] bg-quaternary px-3 py-2 font-mono type-callout text-primary break-all">
                    {authPageUrl}
                  </div>
                  <ol className="mt-3 list-decimal ps-[18px] space-y-1">
                    <li>Follow the steps on that page to paste your YouTube Music cookie from a browser.</li>
                    <li>Press <strong>Check Sign-In Status</strong> below to load your account on the TV.</li>
                  </ol>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={settingsUi.primaryButton}
                      disabled={refreshAuth.isPending || cookieBusy || status.state !== 'present'}
                      onClick={() => void refreshAuth.mutateAsync()}
                    >
                      {refreshAuth.isPending ? 'Checking…' : 'Check Sign-In Status'}
                    </button>
                    {ytState?.browserSignedIn && (
                      <button
                        type="button"
                        className={settingsUi.secondaryButton}
                        disabled={setConnected.isPending || cookieBusy}
                        onClick={() => setConnected.mutate(!ytState.connected)}
                      >
                        {ytState.connected ? 'Disconnect' : 'Connect'}
                      </button>
                    )}
                    {ytState?.browserSignedIn && (
                      <button
                        type="button"
                        className={settingsUi.secondaryButton}
                        disabled={cookieBusy}
                        onClick={() => void callProxyAuth('DELETE')}
                      >
                        Sign Out
                      </button>
                    )}
                  </div>
                </div>
              </section>

              <h2 className={settingsUi.sectionHeader}>Or paste cookie directly</h2>
              <section className={settingsUi.group}>
                <form
                  className="px-4 py-3.5 space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void callProxyAuth('POST', cookieInput);
                  }}
                >
                  <textarea
                    value={cookieInput}
                    onChange={(e) => setCookieInput(e.target.value)}
                    placeholder="Paste Cookie header or Copy as cURL (with SAPISID)…"
                    rows={3}
                    className="w-full rounded-[10px] border-0 bg-quaternary px-3 py-2 font-mono type-callout text-primary outline-none placeholder:text-tertiary focus-visible:ring-2 focus-visible:ring-key/60"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      className={settingsUi.primaryButton}
                      disabled={cookieBusy || !cookieInput.trim()}
                    >
                      {cookieBusy ? 'Saving…' : 'Save Sign-In'}
                    </button>
                  </div>
                  {cookieNotice && <p className="type-callout text-green">{cookieNotice}</p>}
                  {cookieError && <p className="type-callout text-[#ff6b78]">{cookieError}</p>}
                </form>
              </section>
            </>
          ) : (
            <p className={settingsUi.footer}>
              Configure your companion proxy URL in{' '}
              <PrefetchLink to="/settings" className={settingsUi.inlineLink}>
                Settings
              </PrefetchLink>{' '}
              first.
            </p>
          )}

          {ytState?.problem && <p className={settingsUi.footer}>YouTube Music: {ytState.problem}.</p>}
          <p className={settingsUi.footer}>
            Your YouTube Music cookies stay on your companion proxy on your home network and are never sent back to the TV UI.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={settingsUi.centered}>
      <PageHeader title="BitChord Extension" back fallback="/settings" />
      <div className={settingsUi.body}>
        <section className={settingsUi.group} aria-live="polite">
          <div className={settingsUi.row}>
            <span>Status</span>
            <span className={settingsUi.value}>
              {status.state === 'checking' && 'Checking…'}
              {status.state === 'missing' && 'Not installed'}
              {status.state === 'present' && (
                <>
                  <span className={settingsUi.dot} aria-hidden="true" />
                  Installed · v{status.extension.info.version}
                </>
              )}
            </span>
          </div>
          {update.state !== 'unknown' && (
            <div className={settingsUi.row}>
              <span>Latest</span>
              <span className={settingsUi.value}>
                v{update.latest.version}
                {update.state === 'current' && ' · Up to date'}
              </span>
            </div>
          )}
          {status.state === 'present' && (
            <div className={settingsUi.row}>
              <span>Connection</span>
              <span className={settingsUi.value}>
                {status.extension.bridge.transport === 'external' ? 'Direct' : 'Page relay'} ·{' '}
                {status.extension.info.browser === 'firefox' ? 'Firefox' : 'Chromium'}
              </span>
            </div>
          )}
        </section>
        {update.state === 'available' && (
          <>
            <a
              className={`${settingsUi.group} ${settingsUi.download} mt-3`}
              href={forUpdate.href}
              download
              onClick={() => setUpdating(true)}
            >
              <span className={settingsUi.updateDot} aria-hidden="true" />
              <span className={settingsUi.downloadText}>
                <span className={settingsUi.downloadTitle}>Update to v{update.latest.version}</span>
                <span className={settingsUi.downloadDetail}>
                  You have v{update.installed}. Download the new {forUpdate.browser === 'firefox' ? 'Firefox' : 'Chrome'}{' '}
                  build, then reload the extension.
                </span>
              </span>
              <ChevronRight size={16} strokeWidth={2.4} className={settingsUi.chevron} />
            </a>
            {updating && (
              <ol className={settingsUi.steps}>
                {forUpdate.updateSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            )}
          </>
        )}
        <p className={settingsUi.footer}>
          The extension does the networking and sign-in work a web page isn’t allowed to do. Addons and most lyric
          providers work without it.
        </p>

        <h2 className={settingsUi.sectionHeader}>Get the extension</h2>
        <section className={settingsUi.group}>
          {downloads.map(({ browser, title, detail, href, Icon }) => (
            <a
              key={browser}
              className={settingsUi.download}
              href={href}
              download
              onClick={() => setChosen(browser)}
            >
              <Icon size={28} className="text-primary" />
              <span className={settingsUi.downloadText}>
                <span className={settingsUi.downloadTitle}>{title}</span>
                <span className={settingsUi.downloadDetail}>
                  {detail}
                  {browser === currentBrowser && ' · This browser'}
                </span>
              </span>
              <ChevronRight size={16} strokeWidth={2.4} className={settingsUi.chevron} />
            </a>
          ))}
        </section>
        {steps ? (
          <ol className={settingsUi.steps}>
            {steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        ) : (
          <p className={settingsUi.footer}>Pick your browser to download the extension and see how to install it.</p>
        )}

        <h2 className={settingsUi.sectionHeader}>Integrations</h2>
        <section className={settingsUi.group}>
          {INTEGRATIONS.map((integration) => (
            <div key={integration.name} className={settingsUi.integration}>
              <span className={settingsUi.integrationIcon} style={{ backgroundColor: integration.color }}>
                <integration.Icon size={15} />
              </span>
              <span className={settingsUi.integrationName}>{integration.name}</span>
              {status.state === 'present' && integration.capability === 'spotify' ? (
                <SpotifyIntegration />
              ) : status.state === 'present' && integration.capability === 'discord' ? (
                <DiscordIntegration />
              ) : (
                <span className={settingsUi.value}>{integrationStatus(status, integration, auth)}</span>
              )}
            </div>
          ))}
        </section>
        {auth.state === 'ready' && auth.auth.problem && (
          <p className={settingsUi.footer}>YouTube Music: {auth.auth.problem}.</p>
        )}
        <p className={settingsUi.footer}>
          Sign-ins stay inside the extension: this page only ever sees results, never your cookies or tokens.
        </p>
        <p className={settingsUi.footer}>
          Spotify Canvas, Discord presence and Listen Together are in{' '}
          <PrefetchLink to="/settings" className={settingsUi.inlineLink}>
            Settings
          </PrefetchLink>
          .
        </p>
      </div>
    </div>
  );
}
