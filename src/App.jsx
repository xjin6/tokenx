import { useEffect, useMemo, useRef, useState } from "react";
import GravityField from "./components/GravityField";
import {
  ArrowIcon,
  BrandIcon,
  DownloadIcon,
  LogoMark,
  LogoWordmark,
} from "./components/LogoMark";

const RELEASE_ORIGIN = "https://auth.tokenx.dns.army/downloads/";

const FALLBACK_DATA = {
  version: "2.5.0",
  releasedAt: "2026.11.28",
  downloads: {
    mac: {
      filename: "TokenX-2.5.0-mac.zip",
      url: RELEASE_ORIGIN + "TokenX-2.5.0-mac.zip",
      sizeBytes: 37459768,
    },
    windows: {
      filename: "TokenX-2.5.0-windows.exe",
      url: RELEASE_ORIGIN + "TokenX-2.5.0-windows.exe",
      sizeBytes: 58254749,
    },
  },
  updates: [
    {
      title: "Codex Fast",
      description: "Verified Fast endpoints appear in Codex’s native Fast control, with usage attributed to the model actually called.",
    },
    {
      title: "Image generation and editing",
      description: "When supported by your account, generate images in Codex and continue editing with reference images.",
    },
    {
      title: "Stronger permissions and metering",
      description: "Source isolation, permission changes, and shared AI Credit metering stay aligned; stale requests are invalidated safely.",
    },
  ],
};

const SERVICES = [
  {
    key: "codex",
    label: "Codex",
    status: "Connected",
    detail: "Fast + image tools",
    latency: "12 ms",
  },
  {
    key: "claude",
    label: "Claude",
    status: "Ready",
    detail: "Desktop + Code",
    latency: "16 ms",
  },
  {
    key: "grok",
    label: "Grok",
    status: "Ready",
    detail: "Profile synced",
    latency: "18 ms",
  },
];

function useSiteData() {
  const [data, setData] = useState(FALLBACK_DATA);

  useEffect(() => {
    let active = true;
    fetch(import.meta.env.BASE_URL + "site-data.json", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("site_data_unavailable");
        return response.json();
      })
      .then((next) => {
        if (
          active &&
          next?.version &&
          next?.downloads?.mac?.url &&
          next?.downloads?.windows?.url
        ) {
          setData({ ...FALLBACK_DATA, ...next });
        }
      })
      .catch(() => {
        // The static fallback keeps a double-clicked preview fully useful.
      });

    return () => {
      active = false;
    };
  }, []);

  return data;
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return reduced;
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  return (bytes / 1024 / 1024).toFixed(1) + " MiB";
}

function PlatformIcon({ platform }) {
  if (platform === "mac") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M16.8 12.7c0-2.8 2.3-4.1 2.4-4.2a5.2 5.2 0 0 0-4.1-2.2c-1.7-.2-3.4 1-4.3 1s-2.2-1-3.7-.9a5.5 5.5 0 0 0-4.6 2.8c-2 3.4-.5 8.5 1.4 11.2.9 1.4 2 2.9 3.5 2.8 1.4-.1 1.9-.9 3.6-.9 1.7 0 2.2.9 3.7.9 1.5 0 2.5-1.4 3.4-2.7a12 12 0 0 0 1.5-3.1 4.8 4.8 0 0 1-2.8-4.7ZM14 4.5A4.9 4.9 0 0 0 15.1 1a5 5 0 0 0-3.2 1.6 4.6 4.6 0 0 0-1.2 3.3A4.2 4.2 0 0 0 14 4.5Z" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m3 4.2 7.4-1v8.1H3V4.2Zm8.4-1.1L21 1.8v9.5h-9.6V3.1ZM3 12.4h7.4v8.2l-7.4-1v-7.2Zm8.4 0H21v9.7l-9.6-1.4v-8.3Z" />
    </svg>
  );
}

function ServiceGlyph({ service }) {
  return (
    <span className={"service-glyph service-glyph-" + service.key} aria-hidden="true">
      <BrandIcon service={service} />
    </span>
  );
}

function DemoPanel({ reducedMotion }) {
  const panelRef = useRef(null);
  const [activeService, setActiveService] = useState(SERVICES[0]);
  const [pulse, setPulse] = useState(0);

  useEffect(() => {
    if (reducedMotion) return undefined;
    const timer = window.setInterval(() => {
      setPulse((value) => (value + 1) % 3);
    }, 2400);
    return () => window.clearInterval(timer);
  }, [reducedMotion]);

  function onPointerMove(event) {
    if (reducedMotion || event.pointerType === "touch") return;
    const panel = panelRef.current;
    const bounds = panel.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    panel.style.setProperty("--tilt-x", (-y * 5).toFixed(2) + "deg");
    panel.style.setProperty("--tilt-y", (x * 7).toFixed(2) + "deg");
    panel.style.setProperty("--spot-x", ((x + 0.5) * 100).toFixed(1) + "%");
    panel.style.setProperty("--spot-y", ((y + 0.5) * 100).toFixed(1) + "%");
  }

  function resetTilt() {
    const panel = panelRef.current;
    panel.style.setProperty("--tilt-x", "0deg");
    panel.style.setProperty("--tilt-y", "0deg");
    panel.style.setProperty("--spot-x", "50%");
    panel.style.setProperty("--spot-y", "50%");
  }

  return (
    <div className="demo-shell">
      <div className="demo-aura" aria-hidden="true" />
      <div
        className="demo-window"
        ref={panelRef}
        onPointerMove={onPointerMove}
        onPointerLeave={resetTilt}
        aria-label="Interactive TokenX desktop control panel preview"
      >
        <div className="demo-reflection" aria-hidden="true" />
        <div className="demo-topbar">
          <div className="window-lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <span>TOKENX / LOCAL BRIDGE</span>
          <div className="online-chip">
            <i />
            Online
          </div>
        </div>

        <div className="bridge-stage">
          <div className="stage-grid" aria-hidden="true" />
          <div className="scan-line" aria-hidden="true" />
          <div className="orbit orbit-one" aria-hidden="true" />
          <div className="orbit orbit-two" aria-hidden="true" />
          <div className="data-arc data-arc-one" aria-hidden="true" />
          <div className="data-arc data-arc-two" aria-hidden="true" />

          <div className="token-core">
            <div className="core-halo" aria-hidden="true" />
            <LogoMark className="core-mark" />
            <span>Local</span>
          </div>

          {SERVICES.map((service, index) => (
            <button
              type="button"
              key={service.key}
              className={
                "service-node service-node-" +
                service.key +
                (activeService.key === service.key ? " is-active" : "") +
                (pulse === index ? " is-pulsing" : "")
              }
              onClick={() => setActiveService(service)}
              aria-pressed={activeService.key === service.key}
              aria-label={service.label + " — " + service.status}
            >
              <ServiceGlyph service={service} />
              <span className="service-copy">
                <strong>{service.label}</strong>
                <small>{service.status}</small>
              </span>
              <i className="node-status" aria-hidden="true" />
            </button>
          ))}
        </div>

        <div className="demo-console">
          <div className="console-primary">
            <div className="console-heading">
              <span>Active route</span>
              <strong>{activeService.label}</strong>
            </div>
            <div className="console-route">
              <ServiceGlyph service={activeService} />
              <div>
                <strong>{activeService.detail}</strong>
                <span>Encrypted local session</span>
              </div>
              <em>{activeService.latency}</em>
            </div>
          </div>
          <div className="console-stat">
            <span>Shared usage</span>
            <strong>63<small>%</small></strong>
            <div className="usage-meter">
              <i />
            </div>
          </div>
        </div>
      </div>
      <div className="demo-caption">
        <span>Interactive preview</span>
        <span>Select a service node to preview its route</span>
      </div>
    </div>
  );
}

function MiniBridge() {
  return (
    <div className="mini-bridge" aria-hidden="true">
      <span className="mini-core"><LogoMark /></span>
      <span className="mini-service mini-service-a"><BrandIcon service="codex" /></span>
      <span className="mini-service mini-service-b"><BrandIcon service="claude" /></span>
      <span className="mini-service mini-service-c"><BrandIcon service="grok" /></span>
      <i className="mini-line mini-line-a" />
      <i className="mini-line mini-line-b" />
      <i className="mini-line mini-line-c" />
    </div>
  );
}

function FeatureSection() {
  return (
    <section className="section feature-section" id="product" aria-labelledby="product-title">
      <div className="section-heading reveal">
        <p className="section-kicker">CONTROL SURFACE</p>
        <h2 id="product-title">Less switching.<br />More focus.</h2>
        <p>TokenX brings three AI tools into one clean, focused desktop control panel.</p>
      </div>

      <div className="bento-grid">
        <article className="bento-card bento-bridge reveal">
          <div className="card-index">01 / LOCAL</div>
          <h3>One local bridge.</h3>
          <p>Connect Codex, Claude, and Grok locally. Clear status, direct controls, and an uninterrupted workflow.</p>
          <MiniBridge />
        </article>

        <article className="bento-card bento-status reveal">
          <div className="card-index">02 / STATUS</div>
          <h3>Everything in sight.</h3>
          <p>See connection status, plan expiration, and shared usage the moment you open TokenX.</p>
          <div className="status-stack" aria-hidden="true">
            <div><span>Codex</span><i><b style={{ width: "84%" }} /></i><em>Live</em></div>
            <div><span>Claude</span><i><b style={{ width: "68%" }} /></i><em>Ready</em></div>
            <div><span>Grok</span><i><b style={{ width: "52%" }} /></i><em>Ready</em></div>
          </div>
        </article>

        <article className="bento-card bento-launch reveal">
          <div className="card-index">03 / CONTROL</div>
          <h3>Launch. Connect. Done.</h3>
          <p>Download TokenX, enter your activation code, and enable the apps you want to use. Nothing extra.</p>
          <div className="launch-sequence" aria-hidden="true">
            <span><b>01</b>Download</span>
            <i />
            <span><b>02</b>Activate</span>
            <i />
            <span><b>03</b>Flow</span>
          </div>
        </article>

        <article className="bento-card bento-vision reveal">
          <div className="card-index">04 / CODEX</div>
          <h3>Fast, with vision.</h3>
          <p>When supported by your account, use Fast in Codex and generate or edit images without leaving your workflow.</p>
          <div className="vision-grid" aria-hidden="true">
            <i />
            <i />
            <i />
            <span>gpt-image</span>
          </div>
        </article>
      </div>
    </section>
  );
}

function UpdatesSection({ data }) {
  const updates = data.updates?.length ? data.updates.slice(0, 3) : FALLBACK_DATA.updates;

  return (
    <section className="section updates-section" id="updates" aria-labelledby="updates-title">
      <div className="release-glow" aria-hidden="true" />
      <div className="release-meta reveal">
        <p className="section-kicker">LATEST STABLE</p>
        <div className="release-version">
          <span>v</span>
          {data.version}
        </div>
        <p>{data.releasedAt || "2026.11.28"}</p>
      </div>

      <div className="release-content">
        <div className="release-heading reveal">
          <h2 id="updates-title">Faster.<br />Now with vision.</h2>
          <p>Version {data.version} brings verified Codex Fast routing, image capabilities, and stronger source isolation together in one stable release.</p>
        </div>

        <div className="release-list">
          {updates.map((update, index) => (
            <article className="release-item reveal" key={update.title}>
              <span>{"0" + (index + 1)}</span>
              <div>
                <h3>{update.title}</h3>
                <p>{update.description}</p>
              </div>
              <i aria-hidden="true" />
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function DownloadCard({ platform, data, recommended }) {
  const isMac = platform === "mac";
  const label = isMac ? "macOS Universal" : "Windows x64";
  const note = isMac ? "Apple silicon + Intel" : "Windows 10 / 11";

  return (
    <article className={"download-card reveal" + (recommended ? " is-recommended" : "")}>
      <div className="download-card-top">
        <span className="platform-icon"><PlatformIcon platform={platform} /></span>
        {recommended && <span className="recommended-chip">Recommended</span>}
      </div>
      <h3>{label}</h3>
      <p>{note}</p>
      <div className="download-file">
        <span>{data.filename}</span>
        <span>{formatSize(data.sizeBytes)}</span>
      </div>
      <a
        className="download-link"
        href={data.url}
        aria-label={"Download TokenX " + data.filename.replace(/^TokenX-|-(?:mac|windows).*/g, "") + " for " + label}
      >
        <span>Download {isMac ? "for macOS" : "for Windows"}</span>
        <DownloadIcon />
      </a>
    </article>
  );
}

function DownloadSection({ data, platform }) {
  return (
    <section className="section download-section" id="download" aria-labelledby="download-title">
      <div className="download-heading reveal">
        <p className="section-kicker">DOWNLOAD</p>
        <h2 id="download-title">Ready when you are.</h2>
        <p>Download TokenX {data.version}, enter your activation code, and enable the apps you want to use.</p>
        <div className="stable-badge">
          <i />
          Stable release · v{data.version}
        </div>
      </div>

      <div className="download-grid">
        <DownloadCard
          platform="mac"
          data={data.downloads.mac}
          recommended={platform === "mac"}
        />
        <DownloadCard
          platform="windows"
          data={data.downloads.windows}
          recommended={platform === "windows"}
        />
      </div>

      <div className="install-note reveal">
        <span>macOS</span>
        <p>Unzip TokenX, then drag TokenX.app to Applications. If Gatekeeper blocks the first launch, allow it in System Settings or follow the installation guide.</p>
        <a
          href="https://github.com/xjin6/tokenx#macos-installation"
          target="_blank"
          rel="noreferrer"
        >
          Installation guide <ArrowIcon />
        </a>
      </div>
    </section>
  );
}

export default function App() {
  const data = useSiteData();
  const reducedMotion = useReducedMotion();
  const [platform, setPlatform] = useState("windows");
  const [activeSection, setActiveSection] = useState("");

  useEffect(() => {
    const value = (
      navigator.userAgentData?.platform ||
      navigator.platform ||
      navigator.userAgent ||
      ""
    ).toLowerCase();
    setPlatform(value.includes("mac") ? "mac" : "windows");
  }, []);

  useEffect(() => {
    const elements = Array.from(document.querySelectorAll(".reveal"));
    if (reducedMotion || !("IntersectionObserver" in window)) {
      elements.forEach((element) => element.classList.add("is-visible"));
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
    );

    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [data, reducedMotion]);

  useEffect(() => {
    const sections = ["product", "updates", "download"]
      .map((id) => document.getElementById(id))
      .filter(Boolean);

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActiveSection(visible[0].target.id);
      },
      { rootMargin: "-30% 0px -62% 0px" },
    );
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (reducedMotion) return undefined;
    function updatePointer(event) {
      document.documentElement.style.setProperty("--cursor-x", event.clientX + "px");
      document.documentElement.style.setProperty("--cursor-y", event.clientY + "px");
    }
    window.addEventListener("pointermove", updatePointer, { passive: true });
    return () => window.removeEventListener("pointermove", updatePointer);
  }, [reducedMotion]);

  const smartDownload = useMemo(
    () => (platform === "mac" ? data.downloads.mac : data.downloads.windows),
    [data, platform],
  );

  return (
    <>
      <a className="skip-link" href="#main">Skip to main content</a>
      <GravityField />
      <div className="cursor-glow" aria-hidden="true" />
      <div className="page-noise" aria-hidden="true" />

      <header className="site-header">
        <a className="brand" href="#top" aria-label="TokenX home">
          <LogoWordmark className="brand-wordmark" />
        </a>

        <nav className="site-nav" aria-label="Primary navigation">
          {[
            ["product", "Product"],
            ["updates", "Updates"],
            ["download", "Download"],
          ].map(([id, label]) => (
            <a
              key={id}
              href={"#" + id}
              className={activeSection === id ? "is-active" : ""}
            >
              {label}
            </a>
          ))}
        </nav>

        <a
          className="nav-download"
          href={smartDownload.url}
          aria-label={"Download TokenX " + data.version}
        >
          <span>Download v{data.version}</span>
          <ArrowIcon />
        </a>
      </header>

      <main id="main">
        <section className="hero" id="top" aria-labelledby="hero-title">
          <div className="hero-grid" aria-hidden="true" />
          <div className="hero-copy">
            <div className="hero-kicker reveal is-visible">
              <span><i /> Latest stable</span>
              <b>v{data.version}</b>
            </div>
            <h1 id="hero-title" className="reveal is-visible">
              <span>One bridge.</span>
              <span className="hero-gradient">Every model.</span>
            </h1>
            <p className="hero-description reveal is-visible">
              Connect Codex, Claude, and Grok from one desktop control panel. Launch apps, manage connections, and see status and shared usage at a glance.
            </p>
            <div className="hero-actions reveal is-visible">
              <a className="button button-primary" href={smartDownload.url}>
                <span>
                  Download for {platform === "mac" ? "macOS" : "Windows"}
                  <small>v{data.version}</small>
                </span>
                <DownloadIcon />
              </a>
              <a className="button button-secondary" href="#updates">
                See what’s new
                <ArrowIcon />
              </a>
            </div>
            <div className="hero-services reveal is-visible" aria-label="Supported applications">
              {SERVICES.map((service) => (
                <span key={service.key}>
                  <ServiceGlyph service={service} />
                  {service.label}
                </span>
              ))}
            </div>
          </div>

          <div className="hero-demo reveal is-visible">
            <DemoPanel reducedMotion={reducedMotion} />
          </div>

          <div className="scroll-cue" aria-hidden="true">
            <span>SCROLL TO EXPLORE</span>
            <i />
          </div>
        </section>

        <div className="capability-rail" aria-hidden="true">
          <div className="rail-track">
            {[0, 1].map((set) => (
              <div className="rail-set" key={set}>
                <span>CODEX FAST</span><i />
                <span>IMAGE GENERATION</span><i />
                <span>CLAUDE DESKTOP</span><i />
                <span>GROK PROFILES</span><i />
                <span>LOCAL BRIDGE</span><i />
                <span>SHARED USAGE</span><i />
              </div>
            ))}
          </div>
        </div>

        <FeatureSection />
        <UpdatesSection data={data} />
        <DownloadSection data={data} platform={platform} />

        <section className="closing-section" aria-label="Get TokenX">
          <div className="closing-orbit" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <LogoMark className="closing-mark reveal" />
          <p className="section-kicker reveal">TOKENX</p>
          <h2 className="reveal">Less switching.<br />More making.</h2>
          <a className="button button-primary reveal" href={smartDownload.url}>
            Download v{data.version}
            <DownloadIcon />
          </a>
        </section>
      </main>

      <footer className="site-footer">
        <a className="brand footer-brand" href="#top" aria-label="Back to top">
          <LogoWordmark className="brand-wordmark" />
        </a>
        <p>One desktop control panel for Codex, Claude, and Grok.</p>
        <div className="footer-links">
          <a href="#product">Product</a>
          <a href="#updates">Updates</a>
          <a href="#download">Download</a>
          <a href="https://github.com/xjin6/tokenx" target="_blank" rel="noreferrer">
            GitHub
          </a>
        </div>
        <span className="footer-legal">© 2026 TokenX · Proprietary software</span>
      </footer>
    </>
  );
}
